import { DaemonProtocolError } from './daemon-errors'

// Released apps match these sentences, so a new daemon must keep sending them unchanged.
const ERROR_MESSAGES = {
  relay_not_found: 'Relay not found',
  relay_not_attached: 'Relay not attached to this client',
  relay_input_full: 'Relay input is full',
  /** The agent may still run, so nothing may start beside it. */
  relay_spawn_unproven: 'Provider relay started but its exit is unproven'
} as const

export type ProviderRelayErrorCode = keyof typeof ERROR_MESSAGES

/** Why a relay request failed, thrown by the daemon and rebuilt by the app that asked. */
export class ProviderRelayError extends DaemonProtocolError {
  constructor(
    readonly relayErrorCode: ProviderRelayErrorCode,
    message: string = ERROR_MESSAGES[relayErrorCode]
  ) {
    super(message)
  }
}

export function readProviderRelayErrorCode(error: unknown): ProviderRelayErrorCode | undefined {
  return error instanceof ProviderRelayError ? error.relayErrorCode : undefined
}

/** The relay error in a daemon's error reply, or null when it failed for any other reason. */
export function decodeProviderRelayError(
  message: string,
  sentCode: unknown
): ProviderRelayError | null {
  const code = isProviderRelayErrorCode(sentCode) ? sentCode : codeFromMessage(message)
  return code ? new ProviderRelayError(code, message) : null
}

function isProviderRelayErrorCode(value: unknown): value is ProviderRelayErrorCode {
  return typeof value === 'string' && Object.hasOwn(ERROR_MESSAGES, value)
}

/** Daemons outlive app updates, and those from before `relayErrorCode` send only the sentence. */
function codeFromMessage(message: string): ProviderRelayErrorCode | undefined {
  return Object.keys(ERROR_MESSAGES)
    .filter(isProviderRelayErrorCode)
    .find((code) => ERROR_MESSAGES[code] === message)
}
