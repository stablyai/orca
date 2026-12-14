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
}

export type OpenCodeAccountLocator =
  | { kind: 'managed'; managedProfileId: string }
  // One shared OpenCode 2 database holding all compatible saved accounts' credentials.
  | { kind: 'shared' }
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
  permissionMode?: string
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

export function isSharedOpenCodeAccountHome(
  home: AgentSessionAccountHome | null | undefined
): home is OpenCodeAgentSessionAccountHome & { locator: { kind: 'shared' } } {
  return (
    home !== null &&
    home !== undefined &&
    !isLegacyAgentSessionAccountHome(home) &&
    home.kind === 'opencode' &&
    home.locator.kind === 'shared'
  )
}

const SHARED_DEVIN_SESSIONS_HOME = /[\\/]managed-data-accounts[\\/]devin[\\/]sessions$/i

export function isSharedDevinAccountHome(
  home: AgentSessionAccountHome | null | undefined
): home is LegacyAgentSessionAccountHome {
  return (
    home !== null &&
    home !== undefined &&
    isLegacyAgentSessionAccountHome(home) &&
    SHARED_DEVIN_SESSIONS_HOME.test(home.path)
  )
}

export function isSharedManagedAccountHome(
  home: AgentSessionAccountHome | null | undefined
): boolean {
  return isSharedOpenCodeAccountHome(home) || isSharedDevinAccountHome(home)
}

export function agentSessionAccountHomesEqual(
  left: AgentSessionAccountHome,
  right: AgentSessionAccountHome
): boolean {
  if (isLegacyAgentSessionAccountHome(left)) {
    return (
      isLegacyAgentSessionAccountHome(right) &&
      left.variable === right.variable &&
      left.path === right.path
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
  return left.locator.kind === right.locator.kind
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

/** The account a chat's runtime at `fence` launched under; a chat that follows the selection
 *  moves on, so its founding `accountHome` no longer says where it ran. `accountId` names the
 *  saved account where one home holds several (agy swaps its one login); older builds ignore it. */
export type AgentSessionLaunchedAccount = {
  fence: number
  accountHome: AgentSessionAccountHome
  accountId?: string
}

const MAX_LAUNCHED_ACCOUNT_ID_CHARS = 200

export function isOptionalAgentSessionLaunchedAccount(
  value: unknown
): value is AgentSessionLaunchedAccount | undefined {
  return (
    value === undefined ||
    (typeof value === 'object' &&
      value !== null &&
      'fence' in value &&
      typeof value.fence === 'number' &&
      Number.isSafeInteger(value.fence) &&
      value.fence > 0 &&
      'accountHome' in value &&
      isAgentSessionAccountHome(value.accountHome) &&
      (!('accountId' in value) ||
        value.accountId === undefined ||
        isBoundedAccountString(value.accountId, MAX_LAUNCHED_ACCOUNT_ID_CHARS)))
  )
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
      isBoundedAccountString(value.path, MAX_PATH_LENGTH)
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
      PROFILE_ID.test(locator.managedProfileId)
    )
  }
  return locator.kind === 'shared' || locator.kind === 'unmanaged'
}
