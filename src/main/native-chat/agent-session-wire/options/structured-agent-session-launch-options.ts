// Apply bot-level launch options to an existing structured session using native chat's option path.
import { STRUCTURED_LAUNCH_SEED_OPTION_IDS } from '../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { unpickedFastModeIsOff } from '../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChild
} from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { hostStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-host-current-work'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { confirmIdleStructuredAgentSessionOption } from './structured-agent-session-idle-option'

const LAUNCH_SEED_KEY_SET: ReadonlySet<string> = new Set(STRUCTURED_LAUNCH_SEED_OPTION_IDS)

const childResetKeys = new WeakMap<object, Set<string>>()
const sessionClearedOptions = new WeakMap<
  StructuredAgentSessionHostSession,
  { keys: Set<string>; beforeMessageIds: Set<string> }
>()

export function childHasResetLaunchOptions(
  child: Pick<StructuredAgentSessionProviderChild, 'phase' | 'close'> | null | undefined
): boolean {
  return Boolean(
    child && child.phase !== 'starting' && !child.close && childResetKeys.get(child)?.size
  )
}

function addChildResetKeys(child: object, keys: Iterable<string>): void {
  childResetKeys.set(child, new Set([...(childResetKeys.get(child) ?? []), ...keys]))
}

function pruneResolvedKeys(
  set: Set<string>,
  nextOptions: Readonly<Record<string, string>>,
  fastHandledInPlace: boolean
): boolean {
  for (const key of STRUCTURED_LAUNCH_SEED_OPTION_IDS) {
    if (nextOptions[key] !== undefined || (key === 'fastMode' && fastHandledInPlace)) {
      set.delete(key)
    }
  }
  return set.size === 0
}

export function notePickedSessionLaunchOption(
  session: StructuredAgentSessionHostSession | undefined,
  key: string
): void {
  if (!session) {
    return
  }
  const reset = session.child ? childResetKeys.get(session.child) : undefined
  if (reset && reset.delete(key) && reset.size === 0 && session.child) {
    childResetKeys.delete(session.child)
  }
  const cleared = sessionClearedOptions.get(session)
  if (cleared && cleared.keys.delete(key) && cleared.keys.size === 0) {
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
  const preClear =
    cleared !== undefined &&
    ((ids?.clientMessageId !== undefined && cleared.beforeMessageIds.has(ids.clientMessageId)) ||
      (ids?.queuedMessageId !== undefined && cleared.beforeMessageIds.has(ids.queuedMessageId)))
  if (preClear) {
    if (ids?.clientMessageId !== undefined) {
      cleared.beforeMessageIds.delete(ids.clientMessageId)
    }
    if (ids?.queuedMessageId !== undefined) {
      cleared.beforeMessageIds.delete(ids.queuedMessageId)
    }
    const stale = [...cleared.keys].filter((key) => recordOptions?.[key] === undefined)
    if (cleared.beforeMessageIds.size === 0 && session) {
      sessionClearedOptions.delete(session)
    }
    if (stale.length > 0) {
      addChildResetKeys(child, stale)
      return true
    }
  }
  return (childResetKeys.get(child)?.size ?? 0) > 0
}

function optionsEqual(
  left: Readonly<Record<string, string>>,
  right: Readonly<Record<string, string>>
): boolean {
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  return leftKeys.length === rightKeys.length && leftKeys.every((key) => left[key] === right[key])
}

// Keeps per-chat state and unpinned ran-filled keys intact; retires only explicitly cleared keys.
export function applyStructuredAgentSessionLaunchOptions(
  context: StructuredAgentSessionMutationContext & {
    publishRecordNotes: (sessionId: string) => void
  },
  sessionId: string,
  input: {
    provider: string
    options: Readonly<Record<string, string>>
    previousOptions?: Readonly<Record<string, string>>
  }
): Promise<boolean> {
  return context.serialize(sessionId, async () => {
    const { store, adapter, agents } = context.deps
    if (store.deletedChats.hasSession(sessionId) || store.isSessionUnreadable(sessionId)) {
      return false
    }
    const record = store.getRecord(sessionId)
    if (!record || record.provider !== input.provider) {
      return false
    }
    const atRest = record.lease.claimStatus === 'released' && record.lease.ownerProcess === null
    if (record.lease.claimStatus !== 'live' && !atRest) {
      return false
    }
    const definition = agents.definition(record.provider)
    if (!definition) {
      return false
    }
    const previous = record.options ?? {}
    const prevLaunch = input.previousOptions
    const nextModel =
      input.options.model !== undefined && definition.restingOptions.acceptsKey('model')
        ? input.options.model
        : undefined
    const modelCleared = prevLaunch?.model !== undefined && nextModel === undefined
    const modelChanged = nextModel !== undefined && nextModel !== previous.model
    const nextOptions: Record<string, string> = {}
    for (const [key, value] of Object.entries(previous)) {
      if (!LAUNCH_SEED_KEY_SET.has(key)) {
        nextOptions[key] = value
      }
    }
    const clearedKeys: string[] = []
    const fastHandledInPlace =
      unpickedFastModeIsOff(record.provider) && definition.restingOptions.acceptsKey('fastMode')
    for (const key of STRUCTURED_LAUNCH_SEED_OPTION_IDS) {
      const next =
        input.options[key] !== undefined && definition.restingOptions.acceptsKey(key)
          ? input.options[key]
          : undefined
      const wasPinned = prevLaunch ? prevLaunch[key] !== undefined : previous[key] !== undefined
      if (next !== undefined) {
        nextOptions[key] = next
      } else if (wasPinned || (key !== 'model' && (modelCleared || modelChanged))) {
        if (previous[key] !== undefined && !(key === 'fastMode' && fastHandledInPlace)) {
          clearedKeys.push(key)
        }
      } else if (previous[key] !== undefined) {
        nextOptions[key] = previous[key]
      }
    }
    if (optionsEqual(previous, nextOptions)) {
      return false
    }
    const fence = record.lease.runtimeFence
    const session = context.sessions.get(sessionId)
    // Mark the live child before any await so a delayed options-reported cannot re-seed cleared keys.
    const liveChild = session?.child && !session.child.close ? session.child : null
    const priorResetKeys = liveChild ? childResetKeys.get(liveChild) : undefined
    const resetSnapshot = priorResetKeys ? new Set(priorResetKeys) : null
    if (liveChild) {
      if (priorResetKeys && pruneResolvedKeys(priorResetKeys, nextOptions, fastHandledInPlace)) {
        childResetKeys.delete(liveChild)
      }
      if (clearedKeys.length > 0) {
        addChildResetKeys(liveChild, clearedKeys)
      }
    }
    try {
      await store.replaceSessionOptions({
        sessionId,
        fence,
        options: nextOptions,
        now: context.now()
      })
    } catch (error) {
      if (liveChild) {
        if (resetSnapshot) {
          childResetKeys.set(liveChild, resetSnapshot)
        } else {
          childResetKeys.delete(liveChild)
        }
      }
      throw error
    }
    if (session) {
      if (nextOptions.model && nextOptions.model !== previous.model) {
        adapter.noteModelPick?.({ sessionId, fence })
      }
      const existingCleared = sessionClearedOptions.get(session)
      if (
        existingCleared &&
        pruneResolvedKeys(existingCleared.keys, nextOptions, fastHandledInPlace)
      ) {
        sessionClearedOptions.delete(session)
      }
      if (clearedKeys.length > 0) {
        const [queued, recoverable] = await Promise.all([
          session.journal.queuedMessages.list().catch(() => []),
          session.journal.reads.input({ kind: 'recoverable-submissions' }).catch(() => null)
        ])
        const beforeMessageIds = new Set([
          ...(sessionClearedOptions.get(session)?.beforeMessageIds ?? []),
          ...queued.map((card) => card.messageId),
          ...(recoverable?.submissions ?? []).map((submission) => submission.clientMessageId)
        ])
        if (beforeMessageIds.size > 0) {
          sessionClearedOptions.set(session, {
            keys: new Set([...(sessionClearedOptions.get(session)?.keys ?? []), ...clearedKeys]),
            beforeMessageIds
          })
        }
      }
      if (
        !(session.child && childResetKeys.get(session.child)?.size) &&
        nextOptions.model &&
        nextOptions.model !== previous.model
      ) {
        const workHost = { store, sessions: context.sessions }
        const confirming = confirmIdleStructuredAgentSessionOption(
          context,
          {
            sessionId,
            journal: session.journal,
            fence,
            currentWork: () => hostStructuredAgentSessionCurrentWork(workHost, sessionId),
            readWork: (operation) =>
              readHostStructuredAgentSessionWork(workHost, sessionId, operation),
            adapter,
            agents,
            agent: record.provider,
            logger: context.deps.logger,
            persistedOptions: nextOptions,
            persistOptions: (options) =>
              store
                .replaceSessionOptions({ sessionId, fence, options, now: context.now() })
                .then(() => undefined),
            resolvedBy: 'bot-launch-sync',
            publish: () => context.publish(sessionId, session.journal),
            now: context.now
          },
          { key: 'model', value: nextOptions.model }
        )
        context.trackProviderOperation?.(confirming)
        void confirming.catch((error) => {
          context.deps.logger.warn('confirming idle session metadata failed', {
            scope: 'idle-option',
            sessionId,
            error
          })
        })
      }
    }
    context.publishRecordNotes(sessionId)
    return true
  })
}
