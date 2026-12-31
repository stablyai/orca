import { providerDiagnostic } from '#shared/agent-session/failures/agent-session-failure'
import { DaemonRequestTimeoutError } from '../daemon/protocol/daemon-errors'
import type { ProviderRelayPlacementLogFields } from './provider-relay-placed-records'
const KEPT_UNREACHABLE_START_DETAIL =
  "Orca can't reach this chat's agent, which may still be running, so it won't start a second one. Send again once Orca reconnects to it."
const KEPT_ACCESS_DENIED_START_DETAIL =
  "Windows denied access to this chat's terminal daemon. Retrying won't change permissions. Leave the daemon running. Quit Orca completely on that computer and reopen it with the same Windows account and permissions as before. If you originally ran Orca as administrator, choose “Run as administrator”. Check for completed work before sending again."
const KEPT_UNDER_NEWER_ORCA_START_DETAIL =
  "This chat's agent may still be running under a newer version of Orca, so this version won't start a second one. Update Orca to reconnect to it."
const KEPT_UNROUTED_START_DETAIL =
  "This chat's agent may still be running from an earlier session. Send again once it stops."
const KEPT_TREE_CLOSE_UNPROVEN_START_DETAIL =
  "This chat's previous agent exited, but Orca couldn't confirm all of its subprocesses stopped, so it won't start a second one yet. Send again in a moment. If it keeps happening, restart the terminal daemon on the computer running this chat."

export type KeptProviderRelayUnreachableReason =
  | 'unreachable'
  | 'newer-orca'
  | 'windows-access-denied'
  | 'unrouted'
  | 'tree-close-unproven'
  | 'held-by-other'
  | 'attach-failed'

const reconnectDetails: Partial<Record<KeptProviderRelayUnreachableReason, string>> = {
  'newer-orca': KEPT_UNDER_NEWER_ORCA_START_DETAIL,
  'windows-access-denied': KEPT_ACCESS_DENIED_START_DETAIL,
  unrouted: KEPT_UNROUTED_START_DETAIL,
  'tree-close-unproven': KEPT_TREE_CLOSE_UNPROVEN_START_DETAIL
}

/** What prevented this chat from reconnecting, cleared with its run verdict. */
type ReconnectBlocker = 'newer-orca' | 'windows-access-denied'
const reconnectBlockers = new Map<string, ReconnectBlocker>()

export function noteKeptProviderRelayBlocker(
  chatKey: string,
  reason: ReconnectBlocker | null
): void {
  if (reason) {
    reconnectBlockers.set(chatKey, reason)
  } else {
    reconnectBlockers.delete(chatKey)
  }
}

/** A kept agent that may still run must never get a second writer beside it. */
export class KeptProviderRelayUnreachableError extends Error {
  /** Logged by structured-agent-session-logger in errorCause to tell refusal reasons apart. */
  readonly code: KeptProviderRelayUnreachableReason
  readonly providerDiagnostic: ReturnType<typeof providerDiagnostic>

  constructor(
    readonly chatKey: string,
    reason: KeptProviderRelayUnreachableReason = 'unreachable',
    /** Explicit refusal owner; undefined falls back to the session's placement, {} suppresses fallback. */
    readonly owner?: ProviderRelayPlacementLogFields
  ) {
    super('agent_kept_running_unreachable')
    this.name = 'KeptProviderRelayUnreachableError'
    const blocker = reconnectBlockers.get(chatKey)
    this.code =
      reason === 'unreachable' || (blocker === 'newer-orca' && reason !== 'unrouted')
        ? (blocker ?? reason)
        : reason
    this.providerDiagnostic = providerDiagnostic(
      reconnectDetails[this.code] ?? KEPT_UNREACHABLE_START_DETAIL,
      'person'
    )
  }
}

/** Anywhere in a start failure's causes: the unreachable-kept-agent refusal, if any. */
export function keptProviderRelayUnreachableErrorWithin(
  error: unknown,
  depth = 0
): KeptProviderRelayUnreachableError | null {
  if (depth >= 6 || !(error instanceof Error)) {
    return null
  }
  if (error instanceof KeptProviderRelayUnreachableError) {
    return error
  }
  if (error instanceof AggregateError) {
    for (const inner of error.errors) {
      const found = keptProviderRelayUnreachableErrorWithin(inner, depth + 1)
      if (found) {
        return found
      }
    }
    return null
  }
  return keptProviderRelayUnreachableErrorWithin(error.cause, depth + 1)
}

/** Anywhere in a start failure's causes: a refusal beside a possibly running agent proves no exit. */
export function keptProviderRelayUnreachableWithin(error: unknown): boolean {
  return keptProviderRelayUnreachableErrorWithin(error) !== null
}

/** The kept agent was proven gone during a launch reattach; the rebind ends instead of starting anew. */
export class KeptProviderRelayEndedError extends Error {
  constructor(readonly chatKey: string) {
    super('agent_kept_running_ended')
    this.name = 'KeptProviderRelayEndedError'
  }
}

/** Kept relays whose last attach got no answer in time: a busy stream, not a refusal. */
const attachTimedOut = new Set<string>()

export function noteKeptProviderRelayAttach(relayId: string, error?: unknown): void {
  if (error instanceof DaemonRequestTimeoutError) {
    attachTimedOut.add(relayId)
  } else {
    attachTimedOut.delete(relayId)
  }
}

export function keptProviderRelayAttachTimedOut(relayId: string | undefined): boolean {
  return relayId !== undefined && attachTimedOut.has(relayId)
}

/** Chats being reattached at launch: a proven-gone agent ends the rebind instead of starting anew. */
const rebinding = new Set<string>()

export async function withProviderRelayRebind<T>(chatKey: string, run: () => Promise<T>) {
  rebinding.add(chatKey)
  try {
    return await run()
  } finally {
    rebinding.delete(chatKey)
  }
}

export function providerRelayRebinding(chatKey: string): boolean {
  return rebinding.has(chatKey)
}
