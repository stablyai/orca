import { providerDiagnostic } from '../../shared/agent-session/failures/agent-session-failure'
const KEPT_UNREACHABLE_START_DETAIL =
  "Orca can't reach this chat's agent, which may still be running, so it won't start a second one. Send again once Orca reconnects to it."
const KEPT_UNDER_NEWER_ORCA_START_DETAIL =
  "This chat's agent may still be running under a newer version of Orca, so this version won't start a second one. Update Orca to reconnect to it."

/** Chats whose run a newer Orca holds out of this build's reach; cleared with their run verdict. */
const underNewerOrca = new Set<string>()

export function noteKeptProviderRelayUnderNewerOrca(chatKey: string, held: boolean): void {
  if (held) {
    underNewerOrca.add(chatKey)
  } else {
    underNewerOrca.delete(chatKey)
  }
}

/** A kept agent that may still run must never get a second writer beside it. */
export class KeptProviderRelayUnreachableError extends Error {
  readonly providerDiagnostic: ReturnType<typeof providerDiagnostic>

  /** `newerOrca`: this refusal already knows a newer Orca holds the agent. */
  constructor(
    readonly chatKey: string,
    newerOrca = false
  ) {
    super('agent_kept_running_unreachable')
    this.name = 'KeptProviderRelayUnreachableError'
    this.providerDiagnostic = providerDiagnostic(
      newerOrca || underNewerOrca.has(chatKey)
        ? KEPT_UNDER_NEWER_ORCA_START_DETAIL
        : KEPT_UNREACHABLE_START_DETAIL,
      'person'
    )
  }
}

/** Anywhere in a start failure's causes: a refusal beside a possibly running agent proves no exit. */
export function keptProviderRelayUnreachableWithin(error: unknown, depth = 0): boolean {
  if (depth >= 6 || !(error instanceof Error)) {
    return false
  }
  if (error instanceof KeptProviderRelayUnreachableError) {
    return true
  }
  if (error instanceof AggregateError) {
    return error.errors.some((inner) => keptProviderRelayUnreachableWithin(inner, depth + 1))
  }
  return keptProviderRelayUnreachableWithin(error.cause, depth + 1)
}

/** The kept agent was proven gone during a launch reattach; the rebind ends instead of starting anew. */
export class KeptProviderRelayEndedError extends Error {
  constructor(readonly chatKey: string) {
    super('agent_kept_running_ended')
    this.name = 'KeptProviderRelayEndedError'
  }
}

/** Chats being reattached at launch: a proven-gone agent ends the rebind instead of starting anew. */
const rebinding = new Map<string, Set<() => boolean>>()

export async function withProviderRelayRebind<T>(
  chatKey: string,
  run: () => Promise<T>,
  current: () => boolean = () => true
) {
  const guards = rebinding.get(chatKey) ?? new Set()
  const guard = () => current()
  guards.add(guard)
  rebinding.set(chatKey, guards)
  try {
    return await run()
  } finally {
    guards.delete(guard)
    if (guards.size === 0) {
      rebinding.delete(chatKey)
    }
  }
}

export function assertProviderRelayRebindCurrent(chatKey: string): void {
  for (const current of rebinding.get(chatKey) ?? []) {
    if (!current()) {
      throw new KeptProviderRelayUnreachableError(chatKey)
    }
  }
}

export function providerRelayRebinding(chatKey: string): boolean {
  return rebinding.has(chatKey)
}
