import { parseExecutionHostId, type ExecutionHostId } from '../../execution-host/execution-host'
import type { TextActionPickerCatalog } from './agent-launch-picker-text-action'
import { agentPickerLaunchChoices } from './agent-launch-picker-effective-choices'
import { codexChatPickDefaults } from './agent-launch-picker-codex-defaults'
import { agentPickerPanelArguments } from './agent-launch-picker-arguments'
import { agentPickerArgumentsKnown } from './agent-launch-picker-authority'
import {
  withAgentPickerCodexProfile,
  withoutAgentProfileInputs
} from './agent-launch-picker-profile-inputs'
export { withAgentPickerCodexProfile } from './agent-launch-picker-profile-inputs'

import { agentPickerOptions } from './agent-launch-picker-catalog'
import { projectAgentLaunchInputViews } from '../choices/agent-launch-profile'
import type { AgentChoicePatch, AgentDedicatedChoices } from '../choices/agent-launch-choices'
import {
  reconcileAgentChoiceArgs,
  reconcileAgentChoiceArgsDetailed
} from '../choices/agent-choice-reconciliation'
import type { AgentSessionModelCatalogResult } from '../../agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '../../agent-session/options/model-catalog/agent-session-model-option'
import {
  agentMenuRowReady,
  agentMenuRowSupportsChat,
  orderAgentLaunchPickerAgents,
  type NewTabAgentMenuRow
} from './agent-launch-picker-rows'
import type { TuiAgent } from '../catalog/tui-agent'
import type {
  AgentChatPermissionChoice,
  AgentChatPermissionMode
} from '../permissions/agent-chat-permission-mode'
import type { CurrentActionSelection } from '../../source-control/ai/recipes/source-control-action-selection'
import {
  AGENT_PROFILE_OPTION_ID,
  isAgentProfileName,
  supportsAgentProfileChat,
  supportsAgentProfiles
} from '../profiles/agent-profiles'

export type AgentPickerSurface = 'chat' | 'terminal'
export type AgentPickerDraftOwner = object
export type AgentPickerModel = AgentSessionModelOption & {
  isLegacy?: true
  /** Listed only by a matching search, or while it is the current choice. */
  hidden?: true
}
export type AgentPickerKeptDefaultPermission =
  | {
      status: 'ready'
      choice: AgentChatPermissionChoice
      badgeLabel: string
      tooltip: string
    }
  | {
      status: 'unavailable'
      label: string
      badgeLabel: string
    }
export type AgentPickerEntry = {
  textGeneration?: TextActionPickerCatalog
  agent: TuiAgent
  label: string
  description?: string
  aliases?: string[]
  rows: NewTabAgentMenuRow[]
  surfaces: AgentPickerSurface[]
  defaultSurface: AgentPickerSurface
  terminal: AgentDedicatedChoices
  structured: AgentDedicatedChoices
  arguments?: string | null
  catalog: AgentSessionModelCatalogResult
  coherentCatalog?: boolean
  catalogRead?: 'pending' | 'settled' | 'failed' | 'unsupported'
  ownerKey?: string
  /** The active chat whose saved profile scopes this entry's model catalog. */
  catalogSessionId?: string
  draftTarget?: { key: string; worktreeId?: string; repoId?: string; executionHostId: string }
  /** The workspace the agent launches in, whose files and skills its first prompt can name. */
  worktreeId?: string
  defaultsPending?: boolean
  structuredDefaultsPending?: boolean
  /** The workspace's chat seed could not be read: the host applies its own default, so no
   *  listed model is shown as chosen. */
  structuredDefaultsUnread?: boolean
  /** Chooses a setup to keep (a bot's), not a launch: these permissions in the card with
   *  the inherited one as a choice, or none where the permission is set beside the picker. */
  keptSetup?: {
    permissions?: readonly AgentChatPermissionMode[]
    defaultPermission?: AgentPickerKeptDefaultPermission
  }
}
export type AgentPickerDraft = {
  agent: TuiAgent
  surface: AgentPickerSurface
  choices: AgentDedicatedChoices
  argumentsOwner?: string
  arguments?: string | null
  pendingArguments?: string
  delegated?: readonly string[]
  literalKeys?: readonly string[]
  textChanges?: readonly ('model' | 'effort')[]
  acceptedEdits?: { choices: AgentChoicePatch; arguments?: string | null }
  /** A folded sparse edit receipt; never part of a launch or persisted recipe. */
  recipeEdits?: {
    selection: CurrentActionSelection
    changed: boolean
    argumentsAuthored: boolean
  }
  /** The first prompt typed in the panel, set only on the launch: never part of a kept setup. */
  prompt?: string
  /** Codex only: the `--profile` this one launch starts with; a host without profile chats opens a terminal. */
  codexProfile?: string
  /** Account that owned the profile when picked; null names the system default. */
  codexProfileAccountId?: string | null
  /** Token issued for the profile catalog home; the executing host rechecks it before launch. */
  codexProfileHomeBinding?: string
}

export function agentPickerDraft(
  entry: AgentPickerEntry,
  surface = entry.defaultSurface
): AgentPickerDraft {
  return { agent: entry.agent, surface, choices: {}, arguments: undefined }
}

export function editAgentPickerDraft(
  draft: AgentPickerDraft,
  patch: AgentChoicePatch
): AgentPickerDraft {
  const keys = new Set([
    ...(patch.model !== undefined ? ['model'] : []),
    ...Object.keys(patch.options ?? {})
  ])
  const result = reconcileAgentChoiceArgs({
    agent: draft.agent,
    userArgs: '',
    choices: draft.choices,
    mode: 'choice-edit',
    keys,
    patch
  })
  // Terminal text can clear its own flags without making its other lifted values shared choices.
  const argumentsEdit =
    draft.arguments === undefined
      ? undefined
      : reconcileAgentChoiceArgs({
          agent: draft.agent,
          userArgs: draft.arguments ?? '',
          choices: agentPickerLaunchChoices({ ...draft, surface: 'terminal' }).choices,
          mode: 'choice-edit',
          keys,
          patch
        })
  return {
    ...draft,
    choices: result.choices,
    ...(argumentsEdit ? { arguments: argumentsEdit.userArgs || null } : {})
  }
}

export function editAgentPickerArguments(draft: AgentPickerDraft, text: string): AgentPickerDraft {
  return { ...draft, arguments: text || null }
}

/** The named profile a launch draft holds, when the agent and value allow it. */
export function agentPickerSelectedProfile(draft: AgentPickerDraft): string | undefined {
  const profile = draft.choices.options?.[AGENT_PROFILE_OPTION_ID]
  return profile && supportsAgentProfiles(draft.agent) && isAgentProfileName(draft.agent, profile)
    ? profile
    : undefined
}

/** A host without chat profiles launches a selected profile on the terminal instead. */
export function agentPickerLaunchSurface<Surface extends AgentPickerSurface | undefined>(
  draft: AgentPickerDraft | undefined,
  requested: Surface,
  chatTakesProfile = true
): Surface | 'terminal' {
  return requested === 'chat' &&
    draft &&
    agentPickerSelectedProfile(draft) &&
    (!supportsAgentProfileChat(draft.agent) || (draft.agent === 'codex' && !chatTakesProfile))
    ? 'terminal'
    : requested
}

export function agentPickerLaunchInputs(draft: AgentPickerDraft, entry?: AgentPickerEntry) {
  const authorized = !entry || agentPickerArgumentsKnown(entry, draft)
  const current = entry ? agentPickerPanelArguments(entry, draft) : undefined
  const choices = { ...draft.choices, options: { ...draft.choices.options } }
  for (const occurrence of current?.context.occurrences ?? []) {
    if (!draft.literalKeys?.includes(occurrence.key)) {
      continue
    }
    if (occurrence.key === 'model') {
      delete choices.model
    } else if (occurrence.key === 'permissionMode') {
      delete choices.permissionMode
    } else {
      delete choices.options[occurrence.key]
    }
  }
  const result =
    current?.context.result ??
    reconcileAgentChoiceArgsDetailed({
      agent: draft.agent,
      userArgs: authorized ? (draft.arguments ?? '') : '',
      choices,
      mode: 'load',
      keys: new Set([
        'model',
        'permissionMode',
        ...Object.keys(choices.options ?? {}),
        ...agentPickerOptions(draft.agent, choices.model, 'terminal').map((option) => option.id)
      ])
    })
  const inputs = projectAgentLaunchInputViews(draft.agent, choices, result, {
    ...(authorized && draft.arguments !== undefined ? { agentArgs: draft.arguments } : {}),
    modelContext: entry?.terminal.model,
    sourceKeys: current?.context.literalKeys,
    permissionContext: entry?.terminal.permissionMode
  })
  return draft.surface === 'chat' && !supportsAgentProfileChat(draft.agent)
    ? withoutAgentProfileInputs(inputs)
    : inputs
}

export function agentPickerFreshLaunchInputs(
  draft: AgentPickerDraft,
  destination: { surface: AgentPickerSurface; executionHostId: ExecutionHostId | undefined },
  entry?: AgentPickerEntry
) {
  const inputs = agentPickerFreshLaunchSurfaceInputs(draft, destination, entry)
  const profileInputs =
    destination.surface === 'chat' && !supportsAgentProfileChat(draft.agent)
      ? withoutAgentProfileInputs(inputs)
      : inputs
  return withAgentPickerCodexProfile(draft, profileInputs)
}

function agentPickerFreshLaunchSurfaceInputs(
  draft: AgentPickerDraft,
  destination: { surface: AgentPickerSurface; executionHostId: ExecutionHostId | undefined },
  entry?: AgentPickerEntry
) {
  if (
    destination.surface === 'terminal' &&
    parseExecutionHostId(destination.executionHostId)?.kind === 'runtime' &&
    draft.acceptedEdits?.arguments === undefined
  ) {
    // Why: choosing a control can materialize settings text without authoring Arguments.
    return agentPickerLaunchInputs({ ...draft, arguments: undefined })
  }
  if (destination.surface === 'chat' && entry && draft.agent === 'codex' && draft.choices.model) {
    const defaults = codexChatPickDefaults(entry, { ...draft, surface: 'chat' })
    if (Object.keys(defaults).length) {
      const choices = {
        ...draft.choices,
        options: { ...defaults, ...draft.choices.options }
      }
      return agentPickerLaunchInputs({ ...draft, surface: 'chat', choices }, entry)
    }
  }
  return agentPickerLaunchInputs(
    destination.surface === 'chat' ? { ...draft, surface: 'chat' } : draft,
    entry
  )
}

export function agentPickerButtonOrder(entry: AgentPickerEntry): AgentPickerSurface[] {
  return [
    ...entry.surfaces.filter((surface) => surface !== entry.defaultSurface),
    ...entry.surfaces.filter((surface) => surface === entry.defaultSurface)
  ]
}

export { type AgentPickerSetup } from './agent-launch-picker-search'

export { agentPickerEffectiveChoices } from './agent-launch-picker-effective-choices'
export {
  codexChatPickDefaults,
  codexLiveSwitchDefaults
} from './agent-launch-picker-codex-defaults'

export { agentPickerSessionOptions } from '../choices/agent-launch-choices'

export function agentPickerEntriesFromRows(
  rows: readonly NewTabAgentMenuRow[],
  detected: readonly TuiAgent[],
  seed: (agent: TuiAgent) => Pick<AgentPickerEntry, 'terminal' | 'structured' | 'arguments'>,
  label: (agent: TuiAgent) => string,
  defaultAgent: TuiAgent | 'blank' | null | undefined,
  catalogSession?: { agent: string; sessionId: string }
): AgentPickerEntry[] {
  // Why: rows are grouped by surface, so first appearance would rank every chat agent above every CLI one.
  const entries = orderAgentLaunchPickerAgents(defaultAgent, [
    ...new Set(rows.map((row) => row.agent))
  ]).map((agent): AgentPickerEntry => {
    const own = rows.filter((row) => row.agent === agent)
    const chatDefault = own.some((row) => row.kind === 'chat')
    const chat = own.some(agentMenuRowSupportsChat)
    return {
      agent,
      label: label(agent),
      rows: own,
      surfaces: [
        ...(chat ? ['chat' as const] : []),
        ...(detected.includes(agent) ? ['terminal' as const] : [])
      ],
      defaultSurface: chatDefault ? 'chat' : 'terminal',
      ...seed(agent),
      ...(catalogSession && catalogSession.agent === agent
        ? { catalogSessionId: catalogSession.sessionId }
        : {}),
      catalog: { origin: 'unknown' }
    }
  })
  // Agents ready on this host lead, so the many it lacks never bury the few it has.
  const ready = entries.map((entry) => entry.rows.some(agentMenuRowReady))
  return [
    ...entries.filter((_, index) => ready[index]),
    ...entries.filter((_, index) => !ready[index])
  ]
}

export { agentPickerHydrationQueue } from './agent-launch-picker-rows'
