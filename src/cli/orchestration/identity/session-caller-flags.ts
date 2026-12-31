// Fence caller flags before dispatch: older hosts would let a session act as another caller.

import {
  isReservedSenderName,
  RESERVED_SENDER_NAME_ERROR
} from '#shared/orchestration/mailbox/sender-verification'
import type { CommandSpec, IdentityFlag } from '../../discovery/command-spec'
import { RuntimeClientError } from '../../runtime/connection/types'
import {
  injectedSessionAddress,
  readInjectedAgentSessionId
} from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import { isBackgroundWakeSender } from '#shared/orchestration/mailbox/background-wake-sender'

export function refuseConflictingSessionCallerFlags(
  spec: CommandSpec | undefined,
  flags: ReadonlyMap<string, string | boolean>,
  env: NodeJS.ProcessEnv = process.env
): void {
  const sessionId = readInjectedAgentSessionId(env)
  if (!sessionId || !spec?.identityFlagRoles) {
    return
  }
  for (const flagName of IDENTITY_FLAGS) {
    const declared = flags.get(flagName)
    if (
      spec.identityFlagRoles[flagName] === 'caller' &&
      typeof declared === 'string' &&
      !namesInjectedSession(declared, sessionId, env) &&
      !sessionAddressForHost(declared, sessionId, env) &&
      !isSendAsBackgroundWake(spec, flagName, declared)
    ) {
      throw new RuntimeClientError(
        'consumer_fenced',
        `This command runs as agent session ${sessionId}, so --${flagName} ${declared} would act as a ` +
          `different caller. Drop --${flagName}: this session's orchestration commands already act ` +
          `as this session. No request was sent.`
      )
    }
  }
}

const IDENTITY_FLAGS: readonly IdentityFlag[] = ['from', 'terminal']

/** Orca writes its own mail itself, so no command names one of its senders. */
export function refuseReservedSenderName(
  spec: CommandSpec | undefined,
  flags: ReadonlyMap<string, string | boolean>
): void {
  const declared = flags.get('from')
  if (
    spec?.path[0] === 'orchestration' &&
    typeof declared === 'string' &&
    isReservedSenderName(declared)
  ) {
    throw new RuntimeClientError('invalid_argument', RESERVED_SENDER_NAME_ERROR)
  }
}

/** A session's own background job waking it; the host admits it only for the session's own mailboxes. */
function isSendAsBackgroundWake(
  spec: CommandSpec,
  flagName: IdentityFlag,
  declared: string
): boolean {
  return (
    flagName === 'from' &&
    spec.path.join(' ') === 'orchestration send' &&
    isBackgroundWakeSender(declared)
  )
}

// Avoid loading the address codec graph at CLI entry for every command.
function namesInjectedSession(value: string, sessionId: string, env: NodeJS.ProcessEnv): boolean {
  return (
    value === sessionId ||
    value === `${ORCA_SESSION_ADDRESS_PREFIX}${sessionId}` ||
    value === injectedSessionAddress(env)
  )
}

/** Only the host can distinguish this session's /clear lineage root from another caller. */
export function sessionAddressForHost(
  value: string,
  sessionId: string,
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  return value.startsWith(ORCA_SESSION_ADDRESS_PREFIX) &&
    !namesInjectedSession(value, sessionId, env)
    ? value
    : undefined
}
