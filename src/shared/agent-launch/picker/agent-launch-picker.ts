import { parseExecutionHostId, type ExecutionHostId } from '../../execution-host/execution-host'
import type { TextActionPickerCatalog } from './agent-launch-picker-text-action'
import { codexChatPickDefaults } from './agent-launch-picker-codex-defaults'
import { agentPickerPanelArguments } from './agent-launch-picker-arguments'
import { agentPickerArgumentsKnown } from './agent-launch-picker-authority'
import { agentPickerEffectiveChoices } from './agent-launch-picker-effective-choices'

import { agentPickerModels, agentPickerOptions } from './agent-launch-picker-catalog'
import { structuredModelEfforts } from '../../agent-session/options/model-catalog/structured-agent-session-discovered-model'
import {
  isUltracodeEffort,
  offeredEffort
} from '../../native-chat/input/session-options/native-chat-effort-levels'
import { projectAgentLaunchInputViews } from '../choices/agent-launch-profile'
import type { AgentChoicePatch, AgentDedicatedChoices } from '../choices/agent-launch-choices'
import { reconcileAgentChoiceArgsDetailed } from '../choices/agent-choice-reconciliation'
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
}

export function agentPickerDraft(
  entry: AgentPickerEntry,
  surface = entry.defaultSurface
): AgentPickerDraft {
  return { agent: entry.agent, surface, choices: {}, arguments: undefined }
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
  return projectAgentLaunchInputViews(draft.agent, choices, result, {
    ...(authorized && draft.arguments !== undefined ? { agentArgs: draft.arguments } : {}),
    modelContext: entry?.terminal.model,
    sourceKeys: current?.context.literalKeys,
    permissionContext: entry?.terminal.permissionMode
  })
}

/** A chat that names its model replaces the whole saved selection, so the saved options still shown for that model go with it. */
function savedChatPickOptions(
  entry: AgentPickerEntry,
  draft: AgentPickerDraft
): Record<string, string> {
  const saved = Object.entries(agentPickerEffectiveChoices(entry, draft).options ?? {})
  if (!saved.length) {
    return {}
  }
  // The host reads the saved Arguments itself, so what they set stays theirs.
  const { opaqueKeys, occurrences } = agentPickerPanelArguments(entry, {
    ...draft,
    arguments: undefined,
    pendingArguments: undefined,
    argumentsOwner: undefined
  }).context.analysis
  return Object.fromEntries(
    saved.filter(([key]) => !opaqueKeys.has(key) && !occurrences.some((item) => item.key === key))
  )
}

/** A draft outlives a change of host, and an older one refuses Ultracode at a level it never offered. */
function withHostUltracode(draft: AgentPickerDraft, entry: AgentPickerEntry): AgentPickerDraft {
  const { effort, ...options } = draft.choices.options ?? {}
  if (!effort || !isUltracodeEffort(effort) || entry.catalog.origin === 'unknown') {
    return draft
  }
  const models = agentPickerModels(entry, 'chat')
  const model = draft.choices.model ?? entry.structured.model
  const row = models.find(({ id }) => id === model)
  if (!row && model) {
    return draft
  }
  const kept = offeredEffort(effort, (value) =>
    (row ? [row] : models).some((candidate) =>
      structuredModelEfforts(candidate).some((choice) => choice.value === value)
    )
  )
  return kept === effort
    ? draft
    : {
        ...draft,
        choices: { ...draft.choices, options: kept ? { ...options, effort: kept } : options }
      }
}

export function agentPickerFreshLaunchInputs(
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
  if (destination.surface === 'chat' && entry) {
    draft = withHostUltracode(draft, entry)
  }
  if (destination.surface === 'chat' && entry && draft.choices.model) {
    const defaults =
      draft.agent === 'codex'
        ? codexChatPickDefaults(entry, { ...draft, surface: 'chat' })
        : savedChatPickOptions(entry, { ...draft, surface: 'chat' })
    if (Object.keys(defaults).length) {
      return agentPickerLaunchInputs(
        {
          ...draft,
          choices: { ...draft.choices, options: { ...defaults, ...draft.choices.options } }
        },
        entry
      )
    }
  }
  return agentPickerLaunchInputs(draft, entry)
}

export function agentPickerButtonOrder(entry: AgentPickerEntry): AgentPickerSurface[] {
  return [
    ...entry.surfaces.filter((surface) => surface !== entry.defaultSurface),
    ...entry.surfaces.filter((surface) => surface === entry.defaultSurface)
  ]
}

export { agentPickerEffectiveChoices } from './agent-launch-picker-effective-choices'
export {
  codexChatPickDefaults,
  codexLiveSwitchDefaults
} from './agent-launch-picker-codex-defaults'

export function agentPickerEntriesFromRows(
  rows: readonly NewTabAgentMenuRow[],
  detected: readonly TuiAgent[],
  seed: (agent: TuiAgent) => Pick<AgentPickerEntry, 'terminal' | 'structured' | 'arguments'>,
  label: (agent: TuiAgent) => string,
  defaultAgent: TuiAgent | 'blank' | null | undefined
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
