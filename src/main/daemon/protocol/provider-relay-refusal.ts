import { DaemonProtocolError } from './daemon-errors'

// Released apps match these sentences, so a new daemon must keep sending them unchanged.
const REFUSAL_MESSAGES = {
  relay_not_found: 'Relay not found',
  relay_not_attached: 'Relay not attached to this client',
  relay_input_full: 'Relay input is full',
  /** The agent may still run, so nothing may start beside it. */
  relay_spawn_unproven: 'Provider relay started but its exit is unproven'
} as const

export type ProviderRelayRefusal = keyof typeof REFUSAL_MESSAGES

/** A daemon's refusal of a relay request, thrown there and rebuilt by the app that asked. */
export class ProviderRelayRefusedError extends DaemonProtocolError {
  constructor(
    readonly relayRefusal: ProviderRelayRefusal,
    message: string = REFUSAL_MESSAGES[relayRefusal]
  ) {
    super(message)
  }
}

export function readProviderRelayRefusal(error: unknown): ProviderRelayRefusal | undefined {
  return error instanceof ProviderRelayRefusedError ? error.relayRefusal : undefined
}

/** The refusal in a daemon's error reply, or null when it failed for any other reason. */
export function decodeProviderRelayRefusal(
  message: string,
  sentRefusal: unknown
): ProviderRelayRefusedError | null {
  const refusal = isProviderRelayRefusal(sentRefusal) ? sentRefusal : refusalFromMessage(message)
  return refusal ? new ProviderRelayRefusedError(refusal, message) : null
}

function isProviderRelayRefusal(value: unknown): value is ProviderRelayRefusal {
  return typeof value === 'string' && Object.hasOwn(REFUSAL_MESSAGES, value)
}

/** Daemons outlive app updates, and those from before `relayRefusal` send only the sentence. */
function refusalFromMessage(message: string): ProviderRelayRefusal | undefined {
  return Object.keys(REFUSAL_MESSAGES)
    .filter(isProviderRelayRefusal)
    .find((refusal) => REFUSAL_MESSAGES[refusal] === message)
}
