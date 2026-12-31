// Memory-only WeakMap tracking for cleared bot launch options awaiting idle child retirement.
import { STRUCTURED_LAUNCH_SEED_OPTION_IDS } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChild
} from '../host/structured-agent-session-host-types'

// A fresh pick retires an earlier command even when the person reselects the same value.
export const commandInputs = new WeakMap<
  StructuredAgentSessionProviderChild,
  {
    clientMessageId: string
    /** Commands before it with no pick since; their switch can be confirmed later. */
    earlier?: readonly string[]
    saved?: Readonly<Record<string, string>>
  }
>()
export const childResetKeys = new WeakMap<object, Set<string>>()
export const sessionClearedOptions = new WeakMap<
  StructuredAgentSessionHostSession,
  { keys: Set<string>; beforeMessageIds: Set<string> }
>()

export const childHasResetLaunchOptions = (
  child: Pick<StructuredAgentSessionProviderChild, 'phase' | 'close'> | null | undefined
): boolean =>
  Boolean(child && child.phase !== 'starting' && !child.close && childResetKeys.get(child)?.size)

export function pruneResolvedKeys(
  set: Set<string>,
  next: Readonly<Record<string, string>>,
  fastInPlace: boolean
) {
  for (const key of STRUCTURED_LAUNCH_SEED_OPTION_IDS) {
    if (next[key] !== undefined || (key === 'fastMode' && fastInPlace)) {
      set.delete(key)
    }
  }
  return set.size === 0
}

export function beginChildResetUpdate(
  child: StructuredAgentSessionProviderChild | null | undefined,
  next: Readonly<Record<string, string>>,
  cleared: readonly string[],
  fastInPlace: boolean
): (() => void) | null {
  if (!child || child.close) {
    return null
  }
  commandInputs.delete(child)
  const prior = childResetKeys.get(child)
  const snapshot = prior ? new Set(prior) : null
  if (prior && pruneResolvedKeys(prior, next, fastInPlace)) {
    childResetKeys.delete(child)
  }
  if (cleared.length > 0) {
    childResetKeys.set(child, new Set([...(childResetKeys.get(child) ?? []), ...cleared]))
  }
  return () => void (snapshot ? childResetKeys.set(child, snapshot) : childResetKeys.delete(child))
}

export async function readPreClearMessageIds(s: StructuredAgentSessionHostSession) {
  const [q, rec] = await Promise.all([
    s.journal.queuedMessages.list(),
    s.journal.reads.input({ kind: 'recoverable-submissions' })
  ])
  return [...q.map((c) => c.messageId), ...(rec?.submissions ?? []).map((x) => x.clientMessageId)]
}

export function recordPreClearMessageIds(
  s: StructuredAgentSessionHostSession,
  cleared: readonly string[],
  ids: readonly string[]
): void {
  const prev = sessionClearedOptions.get(s)
  const beforeMessageIds = new Set([...(prev?.beforeMessageIds ?? []), ...ids])
  if (beforeMessageIds.size > 0) {
    sessionClearedOptions.set(s, {
      keys: new Set([...(prev?.keys ?? []), ...cleared]),
      beforeMessageIds
    })
  }
}

export function notePickedSessionLaunchOption(
  session: StructuredAgentSessionHostSession | undefined,
  key: string
): void {
  if (session?.child && (key === 'model' || key === 'effort')) {
    commandInputs.delete(session.child)
  }
  const reset = session?.child ? childResetKeys.get(session.child) : undefined
  if (reset?.delete(key) && reset.size === 0 && session?.child) {
    childResetKeys.delete(session.child)
  }
  const cleared = session ? sessionClearedOptions.get(session) : undefined
  if (cleared?.keys.delete(key) && cleared.keys.size === 0 && session) {
    sessionClearedOptions.delete(session)
  }
}

// Prevents pre-clear turns from re-seeding cleared launch options via ran-options.
export function suppressRanOptionsAfterLaunchClear(
  session: StructuredAgentSessionHostSession | undefined,
  child: StructuredAgentSessionProviderChild,
  recordOptions: Readonly<Record<string, string>> | undefined,
  ids?: { clientMessageId?: string; queuedMessageId?: string }
): boolean {
  const cleared = session ? sessionClearedOptions.get(session) : undefined
  let consumed = false
  for (const id of [ids?.clientMessageId, ids?.queuedMessageId]) {
    if (id !== undefined && cleared?.beforeMessageIds.delete(id)) {
      consumed = true
    }
  }
  if (cleared && consumed) {
    const stale = [...cleared.keys].filter((key) => recordOptions?.[key] === undefined)
    if (cleared.beforeMessageIds.size === 0 && session) {
      sessionClearedOptions.delete(session)
    }
    if (stale.length > 0) {
      childResetKeys.set(child, new Set([...(childResetKeys.get(child) ?? []), ...stale]))
      return true
    }
  }
  return Boolean(childResetKeys.get(child)?.size)
}
