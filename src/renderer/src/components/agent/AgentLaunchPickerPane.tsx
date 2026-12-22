import { useRef, type ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { AgentLaunchSetupPanel } from './AgentLaunchSetupPanel'
import { AgentLaunchOpenIn, offeredSurface } from './AgentLaunchOpenIn'
import type { AgentPickerChoice } from './agent-picker-search-rows'
import { useAgentPickerSetup } from './agent-launch-picker-drafts'
import {
  acceptAgentPickerArguments,
  applyAgentPickerEdit
} from '../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import type { AgentPickerSetup } from '../../../../shared/agent-launch/picker/agent-launch-picker-search'
import {
  agentPickerDraft,
  agentPickerLaunchSurface,
  agentPickerSelectedProfile,
  type AgentPickerDraft,
  type AgentPickerEntry,
  type AgentPickerSurface
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { codexProfileChatOffered } from '@/lib/agent-session/launch/codex-profile-chat-support'
import type { AgentLaunchPickerDropdownProps } from './AgentLaunchPickerDropdown'

type Agent = AgentPickerEntry['agent']

export function AgentLaunchPickerPane(
  props: AgentLaunchPickerDropdownProps & {
    leadingChoices?: readonly AgentPickerChoice[]
    entry: AgentPickerEntry
    searchPick?: AgentPickerDraft
    focusSearch?: boolean
    /** Shows another agent's pane, for a search pick that keeps the dropdown open. */
    onShowAgent: (agent: Agent, picked?: AgentPickerDraft) => void
    onSearchQueryChange: (query: string) => void
    onSearchMatches: (agents: readonly string[]) => void
    frame: (search: ReactNode) => ReactNode
    searchSlot: HTMLElement | null
    effortSlot: HTMLElement | null
  }
) {
  const { entry, entries, agent, value, draftForEntry, onPick, onClose, onShowAgent } = props
  const t = useTranslate()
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
    selected?.choices.model === setup.draft.choices.model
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
    // A profile can rule out the draft's chat surface even when no surface was named.
    const resolved =
      accepted && agentPickerLaunchSurface(accepted, surface ?? accepted.surface, chatTakesProfile)
    const launchSurface =
      surface || (accepted && resolved !== accepted.surface) ? resolved : undefined
    const picked = accepted && (launchSurface ? { ...accepted, surface: launchSurface } : accepted)
    if (!picked || !setup.accept(picked, !close)) {
      return
    }
    onPick(entry.agent, picked, entry, launchSurface, permissionPicked.current, modelPicked)
    if (close) {
      onClose()
    }
  }
  const profileSelected = Boolean(agentPickerSelectedProfile(setup.draft))
  const chatTakesProfile =
    entry.agent !== 'codex' || codexProfileChatOffered(entry.draftTarget?.executionHostId)
  const openEntry: AgentPickerEntry =
    profileSelected && !chatTakesProfile && entry.surfaces.includes('terminal')
      ? { ...entry, surfaces: ['terminal'], defaultSurface: 'terminal' }
      : entry
  // The surface Enter and a model pick open with: the one switched on under Open in, if offered here.
  const openSurface = offeredSurface(openEntry, selected?.surface ?? setup.draft.surface)
  /** A model pick applies at once; `close` (Enter) also opens it the default way, as the filled button does. */
  const pickModel = (draft: AgentPickerDraft, close: boolean) => {
    setup.change(draft)
    commit(close, close ? openSurface : undefined, true)
  }
  const pickSearchResult = (result: AgentPickerSetup, close: boolean) => {
    const edit = { kind: 'choice' as const, patch: result.choices }
    if (result.entry.agent === entry.agent) {
      const draft = getEditDraft()
      if (draft) {
        pickModel(applyAgentPickerEdit(entry, draft, edit), close)
      }
      return
    }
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
  if (!setup.ready) {
    return props.frame(null)
  }
  const currentModel = value?.agent === agent ? value?.choices.model : undefined
  const searchEntries = props.agentDisabledReason
    ? entries.filter((candidate) => !props.agentDisabledReason?.(candidate))
    : entries
  const searchPlaceholder = props.agentDisabledReason
    ? t('components.native-chat.composer.searchModels', 'Search models…')
    : undefined
  return (
    <AgentLaunchSetupPanel
      {...{ entry, browseOnTab: props.browseOnTab, browsing }}
      draft={settled ?? setup.draft}
      getDraft={getEditDraft}
      disabled={props.disabled}
      optionWriteInFlight={props.optionWriteInFlight}
      autoFocus={Boolean(props.focusSearch)}
      initialQuery={props.initialQuery}
      searchInputRef={props.searchInputRef}
      searchPlaceholder={searchPlaceholder}
      onSearchQueryChange={props.onSearchQueryChange}
      suppressEmptySearch={props.suppressEmptySearch}
      modelListHeader={props.modelListHeader}
      frame={props.frame}
      searchSlot={props.searchSlot}
      effortSlot={props.effortSlot}
      effortDefault={props.effortDefault}
      density={props.variant === 'switcher' ? 'switcher' : 'model'}
      search={{
        entries: searchEntries,
        current: agent ? { agent, model: currentModel } : undefined,
        onPick: pickSearchResult,
        onPickAgent: pickAgent,
        choices: props.choices,
        searchChoices: [
          ...(props.leadingChoices ?? []),
          ...(props.blankTerminal ? [props.blankTerminal] : [])
        ],
        onMatches: props.onSearchMatches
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
        // Effort, speed and a kept permission apply at once to the agent in use; another agent's wait.
        if (current && (edit === 'choice' || edit === 'speed' || edit === 'permission')) {
          commit(false)
        }
      }}
      onPickModel={pickModel}
      onUse={(draft) => commit(true, draft.surface, true, draft)}
    >
      {props.selectAgentOnTab || entry.textGeneration ? null : (
        <AgentLaunchOpenIn
          entry={openEntry}
          surface={openSurface}
          disabled={props.disabled}
          onChoose={(surface) => commit(true, surface)}
        />
      )}
    </AgentLaunchSetupPanel>
  )
}
