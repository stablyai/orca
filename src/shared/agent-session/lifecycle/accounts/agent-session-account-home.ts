/** Durable account binding: existing single-directory records or OpenCode's data context. */

import type { AgentSessionStoredAgent } from '../records/agent-session-stored-agent'
import type { AgentSessionRecord } from '../agent-session-record'
import type { StructuredAgentId } from '../provider-handles/agent-session-provider-handle'

/** Account root the chat was created or adopted under, where its history was first written. An agent
 *  whose launch follows the selection starts under the account selected now instead. */
export type LegacyAgentSessionAccountHome = {
  /** Environment variable naming the agent's config directory. */
  variable: string
  /** Host-resolved absolute path in the execution host's own path syntax. */
  path: string
  /** ZCode can keep multiple session databases under the same storage root. */
  zcodeSessionDbPath?: string
}

export function offersOpenCodeProviders(
  available: readonly string[],
  required?: readonly string[]
): boolean {
  return required?.every((key) => available.includes(key)) ?? false
}

export type OpenCodeAccountLocator =
  | { kind: 'managed'; managedProfileId: string; requiredIntegrations?: string[] }
  // The user's own environment, read at every launch.
  | { kind: 'unmanaged' }

export type OpenCodeAgentSessionAccountHome = {
  kind: 'opencode'
  locator: OpenCodeAccountLocator
}

export type AgentSessionAccountHome =
  | LegacyAgentSessionAccountHome
  | OpenCodeAgentSessionAccountHome

/** The account `agent` launches under in a chat's location, for the permission mode it runs with. */
export type SwitchAccountHomeResolver = (
  agent: StructuredAgentId,
  record: AgentSessionRecord,
  permissionMode?: string,
  model?: string
) => Promise<AgentSessionAccountHome>

export function isLegacyAgentSessionAccountHome(
  home: AgentSessionAccountHome
): home is LegacyAgentSessionAccountHome {
  return !('kind' in home)
}

export function agentSessionAccountHomePath(home: AgentSessionAccountHome | null): string | null {
  return home && isLegacyAgentSessionAccountHome(home) ? home.path : null
}

export function requireLegacyAgentSessionAccountHome(
  home: AgentSessionAccountHome
): LegacyAgentSessionAccountHome {
  if (!isLegacyAgentSessionAccountHome(home)) {
    throw new Error('Expected a single-directory agent account binding.')
  }
  return home
}

export function agentSessionAccountHomesEqual(
  left: AgentSessionAccountHome,
  right: AgentSessionAccountHome
): boolean {
  if (isLegacyAgentSessionAccountHome(left)) {
    return (
      isLegacyAgentSessionAccountHome(right) &&
      left.variable === right.variable &&
      left.path === right.path &&
      left.zcodeSessionDbPath === right.zcodeSessionDbPath
    )
  }
  if (isLegacyAgentSessionAccountHome(right)) {
    return false
  }
  if (left.locator.kind === 'managed') {
    return (
      right.locator.kind === 'managed' &&
      left.locator.managedProfileId === right.locator.managedProfileId
    )
  }
  return right.locator.kind === 'unmanaged'
}

/** The account home of `agent` at `path`. */
export function agentSessionAccountHome(
  agent: { accountHomeVariable: string },
  path: string
): LegacyAgentSessionAccountHome {
  return { variable: agent.accountHomeVariable, path }
}

/** Whether `home` is the kind of account `agent` pins: its own directory variable, or its locator
 *  kind. It becomes the child's environment, so a record pinning another agent's kind never starts. */
export function agentPinsAccountHome(
  agent: AgentSessionStoredAgent,
  home: AgentSessionAccountHome
): boolean {
  return isLegacyAgentSessionAccountHome(home)
    ? agent.accountHomeVariable !== undefined && home.variable === agent.accountHomeVariable
    : agent.accountLocatorKind === home.kind
}

export type AgentSessionLaunchedAccountRoute = 'managed' | 'system' | 'unknown'

/** The account a chat's runtime at `fence` launched under; a chat that follows the selection
 *  moves on, so its founding `accountHome` no longer says where it ran. `accountId` names the
 *  saved account where one home holds several (agy swaps its one login); older builds ignore it. */
export type AgentSessionLaunchedAccount = {
  fence: number
  accountHome: AgentSessionAccountHome
  accountId?: string
  /** Explicit payer classification; absent on legacy records written before this field existed. */
  route?: AgentSessionLaunchedAccountRoute
  /** The last launch used an agent copy’s own Claude folder. */
  copyHome?: true
}

const MAX_LAUNCHED_ACCOUNT_ID_CHARS = 200

function isOptionalLaunchedAccountRoute(
  value: unknown
): value is AgentSessionLaunchedAccountRoute | undefined {
  return value === undefined || value === 'managed' || value === 'system' || value === 'unknown'
}

export function isAgentSessionLaunchedAccount(
  value: unknown
): value is AgentSessionLaunchedAccount {
  return (
    typeof value === 'object' &&
    value !== null &&
    'fence' in value &&
    typeof value.fence === 'number' &&
    Number.isSafeInteger(value.fence) &&
    value.fence > 0 &&
    'accountHome' in value &&
    isAgentSessionAccountHome(value.accountHome) &&
    (!('accountId' in value) ||
      value.accountId === undefined ||
      isBoundedAccountString(value.accountId, MAX_LAUNCHED_ACCOUNT_ID_CHARS)) &&
    (!('copyHome' in value) || value.copyHome === true) &&
    (!('route' in value) || isOptionalLaunchedAccountRoute(value.route))
  )
}

export function parseAgentSessionLaunchedAccountJson(
  value: unknown
): AgentSessionLaunchedAccount | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(value)
    return isAgentSessionLaunchedAccount(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

export function isOptionalAgentSessionLaunchedAccount(
  value: unknown
): value is AgentSessionLaunchedAccount | undefined {
  return value === undefined || isAgentSessionLaunchedAccount(value)
}

function isBoundedAccountString(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    !value.includes('\u0000')
  )
}

const ENVIRONMENT_VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
export const MAX_PATH_LENGTH = 4096
const PROFILE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** Shape only: whether the variable is the one the record's agent pins is a launch-time question
 *  (`agentDrivesSession`), so an agent that renames its variable never hides its chats. Fields a
 *  newer build adds are ignored, so its records stay readable here. */
export function isAgentSessionAccountHome(value: unknown): value is AgentSessionAccountHome {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  if (!('kind' in value)) {
    return (
      'variable' in value &&
      typeof value.variable === 'string' &&
      ENVIRONMENT_VARIABLE_NAME.test(value.variable) &&
      'path' in value &&
      isBoundedAccountString(value.path, MAX_PATH_LENGTH) &&
      (!('zcodeSessionDbPath' in value) ||
        (value.variable === 'ZCODE_STORAGE_DIR' &&
          isBoundedAccountString(value.zcodeSessionDbPath, MAX_PATH_LENGTH)))
    )
  }
  if (
    value.kind !== 'opencode' ||
    !('locator' in value) ||
    typeof value.locator !== 'object' ||
    value.locator === null ||
    Array.isArray(value.locator) ||
    !('kind' in value.locator)
  ) {
    return false
  }
  const locator = value.locator
  if (locator.kind === 'managed') {
    return (
      'managedProfileId' in locator &&
      typeof locator.managedProfileId === 'string' &&
      PROFILE_ID.test(locator.managedProfileId) &&
      (!('requiredIntegrations' in locator) ||
        (Array.isArray(locator.requiredIntegrations) &&
          locator.requiredIntegrations.length <= 64 &&
          locator.requiredIntegrations.every((id) => typeof id === 'string')))
    )
  }
  return locator.kind === 'unmanaged'
}
