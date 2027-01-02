import { YOLO_TUI_AGENT_ENV } from '../permissions/tui-agent-permissions'
import type { AgentLaunchPreferences } from '../../agent-session/lifecycle/operations/agent-session-host-authority'
import type { SessionOptionValue } from '../../native-chat/input/native-chat-session-options'
import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import {
  readLaunchPermissionChoice,
  agentPermissionChoices,
  agentPermissionHasTerminalChoice
} from '../permissions/tui-agent-permission-choice'
import { isTuiAgent } from '../catalog/tui-agent-config'
import {
  composeAgentLaunchModel,
  hasIndependentAgentLaunchOptions
} from '../../agent-session/options/launch/agent-session-option-launch'
import { getAgentSessionOptionLaunchCatalog } from '../../agent-session/options/agent-session-option-catalog'
import { isAgentSessionOptions } from '../../agent-session/lifecycle/agent-session-record'

/** An agent without a terminal Don't ask flag falls back to Ask, matching structured chats. */
function terminalPermissionChoice(
  agent: AgentType,
  permission: ReturnType<typeof readLaunchPermissionChoice>
): ReturnType<typeof readLaunchPermissionChoice> {
  return permission === 'dont-ask' &&
    isTuiAgent(agent) &&
    !agentPermissionHasTerminalChoice(agent, permission)
    ? 'ask'
    : permission
}

/** Compose model/effort for this terminal; send permission mode only where the agent has a flag. */
export function toAgentLaunchPreferences(
  sessionOptions: Readonly<Record<string, unknown>> | null | undefined,
  agent: AgentType,
  /** Efforts this host's own listing admitted, which the command builder needs to keep the flag. */
  listedEfforts?: readonly string[]
): AgentLaunchPreferences | undefined {
  if (!sessionOptions) {
    return undefined
  }
  const model = composeAgentLaunchModel(agent, sessionOptions)
  const effort =
    typeof sessionOptions.effort === 'string' &&
    sessionOptions.effort.trim() &&
    !(agent === 'claude' && sessionOptions.effort.trim() === 'ultracode')
      ? sessionOptions.effort.trim()
      : undefined
  const mode = terminalPermissionChoice(agent, readLaunchPermissionChoice(sessionOptions))
  const preferences: AgentLaunchPreferences = {
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(effort && listedEfforts ? { listedEfforts } : {}),
    ...(mode && isTuiAgent(agent) && agentPermissionHasTerminalChoice(agent, mode) ? { mode } : {})
  }
  return Object.keys(preferences).length > 0 ? preferences : undefined
}

/** Older authority compilers lose effort-only choices and cannot carry permission environments. */
export function agentLaunchNeedsPreparedCommand(
  agent: AgentType,
  applied: Readonly<Record<string, unknown>> | null | undefined
): boolean {
  return (
    (Object.hasOwn(YOLO_TUI_AGENT_ENV, agent) &&
      readLaunchPermissionChoice(applied) !== undefined) ||
    (typeof applied?.effort === 'string' && !!applied.effort.trim() && !applied.model) ||
    (!!applied && hasIndependentAgentLaunchOptions(agent, applied))
  )
}

function toAgentSessionOptionValues(values: Readonly<Record<string, unknown>> | undefined) {
  return values === undefined
    ? undefined
    : Object.fromEntries(
        Object.entries(values).filter(
          (entry): entry is [string, string | boolean] =>
            typeof entry[1] === 'string' || typeof entry[1] === 'boolean'
        )
      )
}

function allowedTerminalOptionKeys(agent: AgentType): ReadonlySet<string> {
  const keys = new Set<string>(['model', 'effort'])
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  if (!catalog) {
    return keys
  }
  for (const option of catalog.unknownModelOptions ?? []) {
    keys.add(option.id)
  }
  for (const model of catalog.models) {
    for (const option of model.options) {
      keys.add(option.id)
    }
  }
  return keys
}

/** Saved options for a terminal launch, omitting unsupported keys, blank values, chat-only effort, and permissions without a terminal flag except Ask. */
export function toTerminalSessionOptionValues(
  values: Readonly<Record<string, unknown>> | undefined,
  agent: AgentType
): Record<string, SessionOptionValue> | undefined {
  if (!values) {
    return undefined
  }
  // Read permissionMode on the raw input before filtering so an invalid value never falls through to mode.
  const permission = terminalPermissionChoice(agent, readLaunchPermissionChoice(values))
  const sessionOptions = toAgentSessionOptionValues(values)
  if (!sessionOptions) {
    return undefined
  }
  const allowedKeys = allowedTerminalOptionKeys(agent)
  const filtered: Record<string, SessionOptionValue> = {}
  for (const [key, value] of Object.entries(sessionOptions)) {
    if (!allowedKeys.has(key)) {
      continue
    }
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (!trimmed || (agent === 'claude' && key === 'effort' && trimmed === 'ultracode')) {
        continue
      }
      const normalized = key === 'model' || key === 'effort' ? trimmed : value
      if (!isAgentSessionOptions({ [key]: normalized })) {
        continue
      }
      filtered[key] = normalized
    } else if (
      key !== 'model' &&
      key !== 'effort' &&
      isAgentSessionOptions({ [key]: String(value) })
    ) {
      filtered[key] = value
    }
  }
  // Ask without a flag still has to replace the Settings permission, or the launch gains access.
  if (
    permission &&
    isTuiAgent(agent) &&
    (agentPermissionHasTerminalChoice(agent, permission) ||
      (permission === 'ask' &&
        agentPermissionHasTerminalChoice(agent, 'own') &&
        agentPermissionChoices(agent).includes('ask')))
  ) {
    filtered.permissionMode = permission
  }
  return Object.keys(filtered).length > 0 ? filtered : undefined
}
