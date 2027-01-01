import { ComposerAgentCopyChoice } from './ComposerAgentCopyChoice'
import { quickWorkspacePickSurface } from '@/lib/workspace/creation/quick-workspace-agent-selection'
import { useLatestHandler } from '@/lib/use-latest-handler'
import React, { type ComponentProps } from 'react'
import { Settings, Terminal } from 'lucide-react'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { listedAgentIds } from '#shared/agent-launch/picker/agent-launch-picker-listing'
import { agentPickerEntriesFromRows } from '#shared/agent-launch/picker/agent-launch-picker'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  AGENT_SETTINGS_CHOICE,
  type AgentPickerChoice
} from '@/components/agent/agent-picker-search-rows'
import { useComposerCustomChatChoices } from './use-composer-custom-chat-choices'
import { AgentLaunchPicker } from '@/components/agent/AgentLaunchPicker'
import { useAgentPickerDraftScope } from '@/components/agent/agent-launch-picker-drafts'
import { withShownTerminalEffort } from '@/components/agent/agent-picker-shown-effort'
import { useTranslate } from '@/i18n/use-translate'
import type { StartPageComposerProps } from '@/lib/workspace/creation/start-page-composer-props'
import type { NewWorkspaceComposerCardProps } from './new-workspace-composer-card-props'

const loading = { state: 'loading', placeholderCount: 2 } as const
const terminalIcon = <Terminal className="size-3" />
const NO_CONTACTS: readonly AgentPickerChoice[] = []

/** The create form's agent field: `chip` for the start page's prompt box. */
export function ComposerAgentPicker({
  quickAgent,
  agentCopy,
  onAgentCopyChange,
  agentSurfaceRows,
  detectedAgentIds,
  disabledTuiAgents,
  agentPickerDraft,
  agentSetupDisabled,
  onQuickAgentChange,
  createDisabled,
  onCreate,
  defaultTuiAgent,
  onSetDefaultAgent,
  onOpenAgentSettings,
  onPicked,
  disabled,
  modelPill,
  stepEffortRef,
  contacts = NO_CONTACTS,
  contact,
  chip = false
}: Pick<
  NewWorkspaceComposerCardProps,
  | 'quickAgent'
  | 'agentCopy'
  | 'onAgentCopyChange'
  | 'agentSurfaceRows'
  | 'agentPickerDraft'
  | 'agentSetupDisabled'
  | 'onQuickAgentChange'
  | 'detectedAgentIds'
  | 'disabledTuiAgents'
  | 'createDisabled'
  | 'onCreate'
  | 'defaultTuiAgent'
  | 'onSetDefaultAgent'
> &
  Partial<Pick<NewWorkspaceComposerCardProps, 'onOpenAgentSettings'>> & {
    /** Takes the focus once the menu closes, instead of the field itself. */
    onPicked?: () => void
    /** The model and options a new chat starts with, in place of the agent's name. */
    disabled?: boolean
    modelPill?: StartPageComposerProps['modelPill']
    /** Bots and groups listed under the agents. */
    contacts?: readonly AgentPickerChoice[]
    /** The picked one, shown in place of the agent. */
    contact?: { name: string; picture: React.ReactNode }
  } & Pick<ComponentProps<typeof AgentLaunchPicker>, 'chip' | 'stepEffortRef'>): React.JSX.Element {
  const t = useTranslate()
  const draftScope = useAgentPickerDraftScope(agentSurfaceRows?.contextKey)
  const customChoices = useComposerCustomChatChoices({
    agentSurfaceRows,
    quickAgent: contact ? null : quickAgent,
    agentPickerDraft,
    onQuickAgentChange
  })
  const customChoice = customChoices.find((choice) => choice.checked)
  // Memoized like the choices, so the memoized picker keeps its props.
  const customIcon = React.useMemo(
    () => customChoice?.iconAt?.(chip ? 12 : 16),
    [customChoice, chip]
  )
  const pendingAgents = React.useMemo(
    () =>
      listedAgentIds({
        detected: detectedAgentIds,
        disabled: disabledTuiAgents,
        kept: quickAgent && isTuiAgent(quickAgent) ? quickAgent : undefined
      }),
    [detectedAgentIds, disabledTuiAgents, quickAgent]
  )
  // A recipe's host does not exist before Create, so it has no rows and stays pending.
  const pending =
    (agentSurfaceRows?.model.state ?? 'loading') === 'loading' && pendingAgents.length > 0
  const getPendingEntries = React.useCallback(
    () =>
      agentPickerEntriesFromRows(
        pendingAgents.map((agent) => ({ kind: 'terminal', agent })),
        pendingAgents,
        () => ({ terminal: {}, structured: {} }),
        getAgentLabel,
        defaultTuiAgent
      ),
    [pendingAgents, defaultTuiAgent]
  )
  const field = React.useRef<HTMLDivElement>(null)
  const opensSettings = React.useRef(false)
  const openSettings = useLatestHandler((): void => {
    opensSettings.current = true
    const trigger = field.current?.querySelector('button')
    if (trigger) {
      onOpenAgentSettings?.(trigger)
    }
  })
  const settingsLabel = t('auto.components.tab.bar.QuickLaunchButton.348a04c1ad', 'Agent settings…')
  const hasSettings = !!onOpenAgentSettings
  const choices = React.useMemo(() => {
    const base = [...contacts, ...customChoices]
    return hasSettings
      ? [
          ...base,
          {
            id: AGENT_SETTINGS_CHOICE,
            label: settingsLabel,
            icon: <Settings className="size-4" />,
            onSelect: openSettings
          }
        ]
      : base.length
        ? base
        : undefined
  }, [contacts, customChoices, hasSettings, settingsLabel, openSettings])
  const close = useLatestHandler((event: Event) => {
    if (!opensSettings.current && onPicked) {
      event.preventDefault()
      const { activeElement } = document
      // The menu is not modal, so a click elsewhere has already moved the focus.
      if (activeElement === document.body || field.current?.contains(activeElement)) {
        onPicked()
      }
    }
    opensSettings.current = false
  })
  const blank = useLatestHandler(() => onQuickAgentChange(null))
  const pick = useLatestHandler<
    Parameters<ComponentProps<typeof AgentLaunchPicker>['onPick']>,
    void
  >((agent, picked, entry, surface) => {
    const draft =
      picked && entry && !(agentCopy && agent === quickAgent)
        ? withShownTerminalEffort(entry, picked)
        : picked
    onQuickAgentChange(
      agent,
      quickWorkspacePickSurface(
        { agent, draft, surface },
        { agent: quickAgent, copyId: agentCopy, surface: agentSurfaceRows?.surface }
      ),
      draft,
      entry
    )
  })
  const create = useLatestHandler(onCreate)
  const copyRoute = agentCopy ? agentSurfaceRows?.selection.choice?.route : undefined
  const picker = (
    <AgentLaunchPicker
      draftScope={draftScope}
      disabled={disabled}
      chip={chip}
      agentsLoading={pending && agentSurfaceRows !== undefined}
      triggerLabel={contact?.name ?? modelPill?.model}
      triggerDetail={contact ? undefined : modelPill?.options}
      effort={modelPill?.effort}
      chatModel={modelPill?.chatModel}
      stepEffortRef={stepEffortRef}
      model={agentSurfaceRows?.model ?? loading}
      agent={quickAgent}
      value={agentPickerDraft}
      shownSurface={copyRoute && (copyRoute === 'terminal-tui' ? 'terminal' : 'chat')}
      cli={agentSurfaceRows?.selection.cli === true}
      getPendingEntries={pending ? getPendingEntries : undefined}
      setupDisabled={agentSetupDisabled}
      // The start page's button is a menu; its own Send and the task box create.
      onTriggerEnter={createDisabled || chip ? undefined : create}
      emptyLabel={t('auto.components.agent.AgentCombobox.986f946354', 'Blank Terminal')}
      defaultAgent={contact ? undefined : defaultTuiAgent}
      onSetDefault={contact ? undefined : onSetDefaultAgent}
      triggerIcon={
        contact?.picture ?? customIcon ?? (chip && quickAgent === null ? terminalIcon : undefined)
      }
      triggerNamesAgent={!contact && customIcon !== undefined}
      choices={choices}
      onCloseAutoFocus={onPicked ? close : undefined}
      onSelectBlankTerminal={blank}
      onPick={pick}
    />
  )
  return chip ? (
    <div ref={field} className="flex min-w-0">
      {picker}
      {!contact && quickAgent && isTuiAgent(quickAgent) && onAgentCopyChange ? (
        <ComposerAgentCopyChoice
          agent={quickAgent}
          value={agentCopy ?? null}
          onChange={onAgentCopyChange}
        />
      ) : null}
    </div>
  ) : (
    picker
  )
}
