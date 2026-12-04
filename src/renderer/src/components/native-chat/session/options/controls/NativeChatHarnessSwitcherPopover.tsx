import { useMemo, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import {
  AGENT_PICKER_FOOTER_ROW_HEIGHT,
  AgentPickerAgentRail,
  returnToAgentRail,
  useAgentPickerRailPane
} from '../../../../agent/AgentPickerAgentRail'
import { useAgentPickerDraftScope } from '../../../../agent/agent-launch-picker-drafts'
import type { AgentLaunchSetupSearch } from '../../../../agent/agent-picker-search-rows'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { searchAgentPickerModels } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-search'
import type {
  SessionOptionDescriptor,
  SessionOptionsCliUpdate,
  SessionOptionValue
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { nativeChatSessionOptionActionLabel } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'
import { sayNativeChatSessionOptionTranslated as say } from './native-chat-session-option-labels-text'
import { NativeChatModelCombobox } from './NativeChatModelCombobox'
import { NativeChatHarnessAgentModelPane } from './NativeChatHarnessAgentModelPane'
import { HarnessPendingSwitchNotice } from './HarnessPendingSwitchNotice'
import { HarnessPaneStatus } from './HarnessPaneStatus'
import { AgentPickerLoadingFrame } from '../../../../agent/AgentPickerLoadingFrame'
import { NativeChatSessionOptionRows } from './NativeChatSessionOptionRows'
import { NativeChatSessionOptionWriteGroup } from './NativeChatSessionOptionWriteGroup'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'
import {
  catalogUnread,
  useSessionListChoice,
  useOpeningPane,
  usePaneLatch,
  usePaneSearchQuery,
  useHarnessSwitcherOpening
} from './native-chat-harness-switcher-opening'
import { useHarnessSwitcherEntries } from './use-harness-switcher-entries'
import {
  applyLiveSearchPick,
  isLiveAgentPick,
  mergeStagedSearchPick
} from './native-chat-harness-search-pick'
import {
  buildHarnessSwitcherChatEntries,
  matchingHarnessSearchAgents,
  isInlineHarnessOptionRow,
  liveHarnessModelPane,
  commitHarnessRailPick,
  stagedHarnessSwitchOptions,
  switchOptionsFromChoices
} from './native-chat-harness-switcher-options'

type NativeChatHarnessSwitcherPopoverProps = {
  harnessSwitch: NativeChatHarnessSwitchControl
  model: SessionOptionDescriptor
  modelReason: string | null
  options: readonly SessionOptionDescriptor[]
  pendingIds: ReadonlySet<string>
  cliUpdate?: SessionOptionsCliUpdate
  onSetOption: (descriptor: SessionOptionDescriptor, value: SessionOptionValue) => void
  onAction: (descriptor: SessionOptionDescriptor) => void
  onClose: () => void
  onNotePick: () => void
  /** A level picked with a model the session hasn't switched to yet; set once that model offers it. */
  onDeferLiveEffort?: (model: string | null, effort?: string, written?: boolean) => void
  /** A slash command's option, focused as the picker opens. */
  focusOptionId?: string | null
}

/** The 38px search row, six 36px model rows and the effort footer, each with its border. */
const SWITCHER_BODY_HEIGHT = 38 + 6 * 36 + AGENT_PICKER_FOOTER_ROW_HEIGHT

function HarnessSwitcherBody({
  entries,
  agentOrder,
  harnessSwitch,
  paneAgent,
  onSelectPane,
  model,
  modelReason,
  options,
  pendingIds,
  cliUpdate,
  onSetOption,
  onAction,
  onClose,
  onNotePick,
  onDeferLiveEffort,
  focusOptionId,
  pending
}: NativeChatHarnessSwitcherPopoverProps & {
  /** Agents still loading with none shown yet: the picker stays hidden rather than flash a stand-in list. */
  pending?: boolean
  entries: AgentPickerEntry[]
  paneAgent: TuiAgent | null
  onSelectPane: (agent: TuiAgent) => void
  agentOrder?: readonly string[]
}): React.JSX.Element {
  const t = useTranslate()
  const draftScope = useAgentPickerDraftScope()
  const chatEntries = useMemo(
    () =>
      buildHarnessSwitcherChatEntries(
        entries,
        harnessSwitch.activeAgent,
        harnessSwitch.selectedAgent,
        agentOrder
      ),
    [entries, harnessSwitch.activeAgent, harnessSwitch.selectedAgent, agentOrder]
  )

  const activeTuiAgent = isTuiAgent(harnessSwitch.activeAgent) ? harnessSwitch.activeAgent : null
  const pickedPane =
    paneAgent ??
    (isTuiAgent(harnessSwitch.selectedAgent) ? harnessSwitch.selectedAgent : activeTuiAgent)
  const [currentPaneAgent, showPane] = useOpeningPane(
    pickedPane,
    activeTuiAgent,
    Boolean(pending),
    chatEntries,
    onSelectPane
  )
  const paneEntry = currentPaneAgent
    ? (chatEntries.find((entry) => entry.agent === currentPaneAgent) ?? null)
    : null
  const showingLiveActive = currentPaneAgent === harnessSwitch.activeAgent
  // Any pane change (rail, search pick, Cancel) remounts the input empty; the query clears with it.
  const [searchQuery, setSearchQuery] = usePaneSearchQuery(currentPaneAgent)
  // Why kept for the open: a list that swaps when the catalog lands would drop what the user typed.
  // A CLI update noticed while a query is typed waits for the query to clear (or the next open).
  const openedOnSession = useSessionListChoice(
    currentPaneAgent,
    Boolean(pending) || Boolean(cliUpdate),
    paneEntry,
    searchQuery.trim() !== ''
  )
  // The live chat lists its session's own models while the launch catalog is unread, empty or needs a CLI update.
  // A model the session sets through an action (or not as a list) keeps its own control too.
  const liveFromSession =
    showingLiveActive &&
    (model.kind.type !== 'select' || Boolean(model.action) || openedOnSession || !paneEntry)
  const refused = () => {
    if (isTuiAgent(harnessSwitch.selectedAgent)) {
      onSelectPane(harnessSwitch.selectedAgent)
    }
  }
  const selectRailAgent = (next: TuiAgent) => {
    if (showPane(next)) {
      commitHarnessRailPick(next, harnessSwitch, chatEntries, onNotePick, refused)
    }
  }
  // Only another agent's pane (agents loading, unlisted or models unread) waits; the live chat's never does.
  const opening = useHarnessSwitcherOpening(
    !showingLiveActive && (Boolean(pending) || !paneEntry || catalogUnread(paneEntry))
  )
  // A slash command's option takes the first pane's focus as it opens; a later pane's search takes it.
  const requestedAtOpen = usePaneLatch(currentPaneAgent, Boolean(focusOptionId))
  const inlineOptions = options.filter(isInlineHarnessOptionRow)
  const extraOptions = options.filter((row) => !isInlineHarnessOptionRow(row))
  const orderedInlineOptions = [
    ...inlineOptions.filter((row) => row.category === 'thought_level'),
    ...inlineOptions.filter((row) => row.category !== 'thought_level')
  ]
  const activeAgentLabel = structuredAgentLabel(harnessSwitch.activeAgent)
  // Setting the running agent's model or effort is also a pick of that agent: it drops another pick.
  const setLiveOption: typeof onSetOption = (row, value) => {
    // The latest pick wins over a level still waiting for its model.
    // A write the picker holds (one already pending) is no pick, so it leaves the waiting level.
    if (isLiveAgentPick(row, model) && !pendingIds.has(row.id)) {
      onDeferLiveEffort?.(null)
    }
    if (harnessSwitch.pendingSwitch && isLiveAgentPick(row, model)) {
      onNotePick()
      void harnessSwitch.switchTo(harnessSwitch.activeAgent)
    }
    onSetOption(row, value)
  }
  const liveModelPane = liveHarnessModelPane(activeTuiAgent, model, options, setLiveOption)
  const searchResults = useMemo(
    () => ({ query: searchQuery, setups: searchAgentPickerModels(chatEntries, searchQuery) }),
    [chatEntries, searchQuery]
  )
  const matchingAgents = matchingHarnessSearchAgents(chatEntries, searchQuery, searchResults.setups)
  const search: AgentLaunchSetupSearch = {
    entries: chatEntries,
    results: searchResults,
    modelsOnly: true,
    current: isTuiAgent(harnessSwitch.selectedAgent)
      ? {
          agent: harnessSwitch.selectedAgent,
          model:
            stagedHarnessSwitchOptions(harnessSwitch.selectedAgent, harnessSwitch)?.model ??
            (harnessSwitch.selectedAgent === harnessSwitch.activeAgent &&
            model.kind.type === 'select'
              ? String(model.fallbackModel ?? model.kind.currentValue ?? '')
              : undefined)
        }
      : undefined,
    onPick: (result, close) => {
      onNotePick()
      const picked = switchOptionsFromChoices(result.choices) ?? {}
      showPane(result.entry.agent)
      if (result.entry.agent === harnessSwitch.activeAgent) {
        // The live chat's own model and level are written in place, which drops another agent's pick.
        const applied = applyLiveSearchPick(
          picked,
          model,
          options,
          setLiveOption,
          pendingIds.has(model.id),
          onDeferLiveEffort
        )
        if (applied && close) {
          onClose()
        }
        return
      }
      // A search pick edits the saved choices rather than replacing them; a refusal keeps it open.
      const staged = stagedHarnessSwitchOptions(result.entry.agent, harnessSwitch)
      void harnessSwitch
        .switchTo(
          result.entry.agent,
          mergeStagedSearchPick(staged, picked, result.entry, result.model),
          result.model.label
        )
        .then((ok) => {
          if (!ok) {
            refused()
          } else if (close) {
            onClose()
          }
        })
    },
    onPickAgent: (entry, close) => {
      selectRailAgent(entry.agent)
      if (close) {
        onClose()
      }
    }
  }
  const railPane = useAgentPickerRailPane()
  const hasRail = chatEntries.length > 0
  const bodyHeight = hasRail ? SWITCHER_BODY_HEIGHT : undefined
  const frame = (pane: ReactNode): ReactNode => (hasRail ? railPane.frame(pane) : pane)
  // Only another agent's pane waits on its models; the rail stays, so the running agent is a click away.
  // A picked agent not listed yet never shows the running agent's controls under it.
  const pickUnlisted = !paneEntry && !showingLiveActive
  const paneLoading = opening !== 'ready'
  if (paneLoading && !hasRail) {
    return <AgentPickerLoadingFrame height={SWITCHER_BODY_HEIGHT} hidden={opening === 'hidden'} />
  }

  return (
    <div
      // The list stops on a whole row, so no row is cut off at rest, footer or not.
      className="scrollbar-sleek flex min-h-0 flex-col overflow-y-auto [&_[cmdk-list]]:min-h-18 [&_[cmdk-list]]:max-h-[round(down,100%,36px)]! [&_[cmdk-root]]:min-h-28"
      style={{ height: bodyHeight }}
      data-agent-launch-picker="true"
      data-picker-pending={opening === 'hidden' || undefined}
      data-picker-loading={paneLoading ? '' : undefined}
      onKeyDownCapture={returnToAgentRail}
    >
      {hasRail ? (
        <AgentPickerAgentRail
          entries={chatEntries}
          pane={currentPaneAgent}
          matchingAgents={matchingAgents}
          searchRef={railPane.searchRef}
          onSelect={selectRailAgent}
          paneRef={railPane.paneRef}
        />
      ) : null}
      {pickUnlisted || paneLoading || (!showingLiveActive && catalogUnread(paneEntry)) ? (
        frame(<HarnessPaneStatus />)
      ) : !paneEntry || liveFromSession ? (
        <>
          {frame(
            model.kind.type === 'select' && !model.action ? (
              <NativeChatModelCombobox
                choices={model.kind.choices}
                currentValue={model.fallbackModel ?? model.kind.currentValue}
                readOnly={!model.settable}
                readOnlyReason={modelReason}
                busy={pendingIds.has(model.id) || harnessSwitch.switching}
                onSelect={(value) => setLiveOption(model, value)}
                cliUpdate={cliUpdate}
                autoFocus={!requestedAtOpen}
                placeholder={t('agentPicker.searchAgentModels', 'Search {{agent}} models…', {
                  agent: activeAgentLabel
                })}
              />
            ) : (
              <NativeChatSessionOptionWriteGroup
                busy={pendingIds.has(model.id)}
                className="flex flex-col p-1"
              >
                {modelReason && !model.settable ? (
                  <div className="px-2 py-1 text-xs text-muted-foreground">{modelReason}</div>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={!model.settable}
                  className="w-full justify-start"
                  onClick={() => onAction(model)}
                >
                  {nativeChatSessionOptionActionLabel(model, say)}
                </Button>
              </NativeChatSessionOptionWriteGroup>
            )
          )}
          <div className="flex min-h-9 min-w-0 shrink-0 items-center border-t border-border px-2.5 py-1.5">
            <div className="min-w-0 flex-1">
              <NativeChatSessionOptionRows
                options={orderedInlineOptions}
                shownReason={model.settable ? null : modelReason}
                pendingIds={pendingIds}
                divided={false}
                layout="inline"
                onSet={setLiveOption}
                onAction={onAction}
              />
            </div>
          </div>
          {extraOptions.length > 0 ? (
            <NativeChatSessionOptionRows
              options={extraOptions}
              shownReason={model.settable ? null : modelReason}
              pendingIds={pendingIds}
              onSet={setLiveOption}
              onAction={onAction}
            />
          ) : null}
        </>
      ) : (
        <NativeChatHarnessAgentModelPane
          key={paneEntry.agent}
          entry={paneEntry}
          draftScope={draftScope}
          staged={stagedHarnessSwitchOptions(paneEntry.agent, harnessSwitch)}
          autoFocusSearch={!requestedAtOpen}
          live={showingLiveActive ? liveModelPane : undefined}
          frame={frame}
          search={search}
          searchSlot={railPane.searchSlot}
          onSearchQueryChange={setSearchQuery}
          onCommit={(agent, nextOptions, modelLabel) => {
            onNotePick()
            return harnessSwitch.switchTo(agent, nextOptions, modelLabel)
          }}
          onClose={onClose}
        />
      )}
      {paneEntry &&
      !liveFromSession &&
      showingLiveActive &&
      liveModelPane &&
      extraOptions.length > 0 ? (
        <NativeChatSessionOptionRows
          options={extraOptions}
          shownReason={null}
          pendingIds={pendingIds}
          onSet={setLiveOption}
          onAction={onAction}
        />
      ) : null}
      {harnessSwitch.pendingSwitch ? (
        <HarnessPendingSwitchNotice harnessSwitch={harnessSwitch} onNotePick={onNotePick} />
      ) : null}
    </div>
  )
}

function ObservedHarnessSwitcherPopover(
  props: NativeChatHarnessSwitcherPopoverProps & {
    paneAgent: TuiAgent | null
    onSelectPane: (agent: TuiAgent) => void
  }
): React.JSX.Element {
  const { entries, agentOrder, settled } = useHarnessSwitcherEntries(
    props.harnessSwitch,
    props.paneAgent,
    true
  )
  return (
    <HarnessSwitcherBody
      {...props}
      entries={entries}
      agentOrder={agentOrder}
      pending={!settled && entries.length === 0}
    />
  )
}

export function NativeChatHarnessSwitcherPopover(
  props: NativeChatHarnessSwitcherPopoverProps
): React.JSX.Element {
  const selectedTuiAgent = isTuiAgent(props.harnessSwitch.selectedAgent)
    ? props.harnessSwitch.selectedAgent
    : null
  const [paneAgent, setPaneAgent] = useState<TuiAgent | null>(selectedTuiAgent)
  const [seenSelected, setSeenSelected] = useState(selectedTuiAgent)
  if (selectedTuiAgent !== seenSelected) {
    setSeenSelected(selectedTuiAgent)
    setPaneAgent(selectedTuiAgent)
  }
  if (props.harnessSwitch.entries) {
    return (
      <HarnessSwitcherBody
        {...props}
        entries={props.harnessSwitch.entries}
        paneAgent={paneAgent}
        onSelectPane={setPaneAgent}
      />
    )
  }
  return (
    <ObservedHarnessSwitcherPopover {...props} paneAgent={paneAgent} onSelectPane={setPaneAgent} />
  )
}
