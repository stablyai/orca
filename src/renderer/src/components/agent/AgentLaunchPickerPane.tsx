import { useRef, type ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { AgentLaunchModelList, AgentLaunchSetupPanel } from './AgentLaunchSetupPanel'
import { AgentLaunchOpenIn, offeredSurface } from './AgentLaunchOpenIn'
import { customChatEffort } from './custom-chat-picker'
import type {
  AgentPickerChoice,
  CustomChatTab,
  AgentLaunchSetupSearch
} from './agent-picker-search-rows'
import { useAgentPickerSetup } from './agent-launch-picker-drafts'
import {
  acceptAgentPickerArguments,
  applyAgentPickerEdit
} from '../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import type { AgentPickerSetup } from '../../../../shared/agent-launch/picker/agent-launch-picker-search'
import {
  agentPickerDraft,
  type AgentPickerDraft,
  type AgentPickerEntry,
  type AgentPickerSurface
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentLaunchPickerDropdownProps } from './AgentLaunchPickerDropdown'

type Agent = AgentPickerEntry['agent']

type PaneProps = AgentLaunchPickerDropdownProps & {
  leadingChoices?: readonly AgentPickerChoice[]
  chatTabs?: readonly CustomChatTab[]
  searchPick?: AgentPickerDraft
  focusSearch?: boolean
  onShowAgent: (agent: Agent, picked?: AgentPickerDraft) => void
  onSearchQueryChange: (query: string) => void
  onSearchMatches: (agents: readonly string[]) => void
  frame: (search: ReactNode) => ReactNode
  searchSlot: HTMLElement | null
  effortSlot: HTMLElement | null
}

export function AgentLaunchPickerPane(
  props: PaneProps & { entry: AgentPickerEntry | CustomChatTab }
) {
  const { entry, entries, agent, value, draftForEntry, onPick, onClose, onShowAgent } = props
  const t = useTranslate()
  const pickSearchResult = (result: AgentPickerSetup, close: boolean) => {
    const edit = { kind: 'choice' as const, patch: result.choices }
    const other = result.entry
    const base =
      (value?.agent === other.agent ? value : undefined) ??
      draftForEntry?.(other) ??
      agentPickerDraft(other)
    const edited = applyAgentPickerEdit(other, base, edit)
    const modelPicked = true
    if (close) {
      const surface = offeredSurface(other, base.surface)
      onPick(other.agent, { ...edited, surface }, other, surface, undefined, modelPicked)
      onClose()
    } else {
      onPick(other.agent, edited, other, undefined, undefined, modelPicked)
      onShowAgent(other.agent, edited)
    }
  }
  // As the agent rows did: the form's setup for the agent in use, else only the agent and how it opens.
  const pickAgent = (picked: AgentPickerEntry, close: boolean) => {
    if (props.browseOnTab) {
      return onShowAgent(picked.agent)
    }
    const held = value?.agent === picked.agent ? value : undefined
    if (held) {
      onPick(picked.agent, held, picked)
    } else {
      const row = picked.rows.find((candidate) =>
        picked.defaultSurface === 'chat'
          ? candidate.kind === 'chat'
          : candidate.kind === 'terminal' || candidate.kind === 'cli'
      )
      onPick(
        picked.agent,
        undefined,
        undefined,
        picked.agent !== agent && row?.kind === 'chat' ? 'chat' : undefined
      )
    }
    ;(close ? onClose : () => onShowAgent(picked.agent))()
  }
  const currentModel = value?.agent === agent ? value?.choices.model : undefined
  const searchEntries = props.agentDisabledReason
    ? entries.filter((candidate) => !props.agentDisabledReason?.(candidate))
    : entries
  const searchPlaceholder = props.agentDisabledReason
    ? t('components.native-chat.composer.searchModels', 'Search models…')
    : undefined
  const search: AgentLaunchSetupSearch = {
    entries: searchEntries,
    current: agent ? { agent, model: currentModel } : undefined,
    onPick: pickSearchResult,
    onPickAgent: pickAgent,
    choices: props.choices,
    choicesInList: props.inPopover,
    searchChoices: [
      ...(props.leadingChoices ?? []),
      ...(props.blankTerminal ? [props.blankTerminal] : [])
    ],
    chatTabs: props.chatTabs,
    onClose,
    onMatches: props.onSearchMatches
  }
  const panel = {
    ...props,
    unpicked: props.blankTerminal?.checked === false && !('customChat' in entry && entry.checked),
    autoFocus: Boolean(props.focusSearch),
    searchPlaceholder,
    density: props.variant === 'switcher' ? ('switcher' as const) : ('model' as const),
    search
  }
  if ('customChat' in entry) {
    const { agent, model, effort, models, live, onPick } = entry.customChat
    const current = models.find((item) => item.id === model)
    const canEdit = entry.checked && !props.disabled && (!live || live.effort?.settable)
    return (
      <AgentLaunchModelList
        {...panel}
        entry={undefined}
        agent={agent}
        label={entry.label}
        browsing={!entry.checked}
        state={{
          models,
          currentModel: model,
          hasModels: true,
          catalogPending: false,
          catalogMessage: null,
          catalogRetryable: false,
          modelInArguments: false,
          modelDisabled: Boolean(props.disabled || entry.customChat.modelDisabled),
          optionRows: live?.effort
            ? [{ ...live.effort, settable: Boolean(canEdit) }]
            : customChatEffort(
                current,
                effort,
                { disabled: !canEdit, effortDefault: props.effortDefault },
                t
              )
        }}
        onEdit={(edit) => {
          const level = edit.kind === 'choice' && edit.patch.options?.effort
          if (!canEdit || typeof level !== 'string' || props.optionWriteInFlight) {
            return
          }
          if (live) {
            live.onEffort(level)
          } else if (current) {
            onPick(current, level)
          }
        }}
        onPick={(edit, close) => {
          const picked =
            edit.kind === 'choice' && models.find((item) => item.id === edit.patch.model)
          if (picked) {
            onPick(picked)
            if (close) {
              onClose()
            }
          }
        }}
        onUse={onClose}
      />
    )
  }
  return <BuiltInPickerPane {...panel} entry={entry} />
}

function BuiltInPickerPane(
  props: PaneProps & {
    entry: AgentPickerEntry
    search: AgentLaunchSetupSearch
    density: 'switcher' | 'model'
    autoFocus: boolean
    searchPlaceholder?: string
    /** The form holds a custom agent, so nothing in this pane may look picked. */
    unpicked: boolean
  }
) {
  const { entry, value, agent, draftForEntry, onPick, onClose } = props
  const selected = value?.agent === entry.agent ? value : undefined
  const source = draftForEntry?.(entry)
  const current = agent === entry.agent
  const browsing = Boolean(props.browseOnTab) && !current
  const setup = useAgentPickerSetup({
    entry,
    // Without a form source, the form's own value is what a kept setup must still derive from.
    initial: props.searchPick ?? source ?? selected,
    seed: props.searchPick ?? selected ?? source,
    surface: selected?.surface ?? source?.surface ?? props.searchPick?.surface,
    draftScope: props.draftScope,
    mode: 'select',
    open: true,
    discardOnUnmount: browsing
  })
  // Show and edit the selection the composer shows; it already carries an in-flight pick.
  const settled =
    props.variant === 'switcher' &&
    current &&
    !props.disabled &&
    (selected?.choices.model === setup.draft.choices.model ||
      (props.keptAgent === 'antigravity' &&
        entry.agent === props.keptAgent &&
        selected?.choices.model))
      ? selected
      : undefined
  const getEditDraft = () => {
    const draft = setup.getDraft()
    return draft && (settled ?? draft)
  }
  // Why: a form that keeps a permission apart from the agent must tell a chosen one from one only shown.
  const permissionPicked = useRef(false)
  /** Takes the pane's setup into the form; `surface` when the user named where it opens. */
  const commit = (
    close: boolean,
    surface?: AgentPickerSurface,
    modelPicked = false,
    submitted?: AgentPickerDraft
  ) => {
    const draft = submitted ?? setup.getDraft()
    const accepted = draft && acceptAgentPickerArguments(entry, draft)
    const picked = accepted && (surface ? { ...accepted, surface } : accepted)
    if (!picked || !setup.accept(picked, !close)) {
      return
    }
    onPick(entry.agent, picked, entry, surface, permissionPicked.current, modelPicked)
    if (close) {
      onClose()
    }
  }
  // The surface Enter and a model pick open with: the one switched on under Open in, if offered here.
  const formSurface = current ? props.shownSurface : undefined
  const openSurface = offeredSurface(entry, formSurface ?? selected?.surface ?? setup.draft.surface)
  /** A model pick applies at once; `close` (Enter) also opens it the default way, as the filled button does. */
  const pickModel = (draft: AgentPickerDraft, close: boolean) => {
    setup.change(draft)
    commit(close, close && !formSurface ? openSurface : undefined, true)
  }
  if (!setup.ready) {
    return props.frame(null)
  }
  return (
    <AgentLaunchSetupPanel
      {...props}
      browsing={browsing || props.unpicked}
      draft={settled ?? setup.draft}
      getDraft={getEditDraft}
      search={{
        ...props.search,
        onPick: (result, close) => {
          if (result.entry.agent !== entry.agent) {
            props.search.onPick(result, close)
            return
          }
          const draft = getEditDraft()
          if (draft) {
            pickModel(
              applyAgentPickerEdit(entry, draft, { kind: 'choice', patch: result.choices }),
              close
            )
          }
        }
      }}
      onDraftChange={(draft, edit) => {
        // Same as chats clears the permission through a choice edit, so a changed one counts too.
        if (
          edit === 'permission' ||
          setup.getDraft()?.choices.permissionMode !== draft.choices.permissionMode
        ) {
          permissionPicked.current = true
        }
        setup.change(draft)
        // Effort, speed and a kept permission apply at once, except while browsing another agent in a switcher.
        if (!browsing && (edit === 'choice' || edit === 'speed' || edit === 'permission')) {
          commit(false)
        }
      }}
      onPickModel={pickModel}
      onUse={(draft) => commit(true, formSurface ? undefined : draft.surface, true, draft)}
    >
      {props.selectAgentOnTab || entry.textGeneration ? null : (
        <AgentLaunchOpenIn
          entry={entry}
          surface={props.unpicked ? undefined : openSurface}
          disabled={props.disabled}
          onChoose={(surface) => commit(true, surface)}
        />
      )}
    </AgentLaunchSetupPanel>
  )
}
