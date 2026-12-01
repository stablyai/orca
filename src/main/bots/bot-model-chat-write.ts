// Moves one chat's model and effort the way a pick in its composer does, never starting its agent.
import { randomUUID } from 'node:crypto'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionCaller } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { createStructuredAgentSessionOperationId } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import {
  botModelValues,
  optionsWithBotModel,
  sameBotModelValues,
  type BotModelValues
} from '../../shared/bots/bot-model-change'

type ChatHost = Pick<
  StructuredAgentSessionHost,
  'deps' | 'agentRunning' | 'setOption' | 'serialize' | 'reads'
>

const hostNow = (host: ChatHost): number => host.deps.now?.() ?? Date.now()

/** `previous`: what the record held right before the write; `current`: what it holds after. */
export type BotModelChatWrite = { previous: BotModelValues; current: BotModelValues } & (
  | { outcome: 'updated' | 'unchanged' | 'skipped-changed' }
  | { outcome: 'pending-live' | 'refused'; reason: string }
)

export type BotModelChatWriteGuard = {
  /** A restore: write only while the chat still holds these, never over a later pick, and so only at
   *  rest, where the check and the write are one step of the chat's lane. */
  expected?: BotModelValues
  /** Why the chat is no longer one to write (it became a worker, moved, changed agent), or null. */
  refusal: () => string | null
  /** Hears, in the chat's lane right before the write, what it replaces and what it writes. */
  intend?: (previous: BotModelValues, applied: BotModelValues) => void
}

/** A running agent takes the picks as its composer sends them, for its next turn; a chat at rest has
 *  them saved on its record, which its next start replays. Both decide in the chat's own lane. */
export async function writeBotModelChat(
  host: ChatHost,
  caller: StructuredAgentSessionCaller,
  sessionId: string,
  /** The values to write, from what the chat holds when its turn in the lane comes. */
  targetOf: (now: BotModelValues) => BotModelValues,
  guard: BotModelChatWriteGuard
): Promise<BotModelChatWrite> {
  const read = (): BotModelValues => botModelValues(host.deps.store.getRecord(sessionId)?.options)
  let target = targetOf(read())
  /** The chat as it is now, if this write may go ahead. */
  const admit = (): BotModelChatWrite | null => {
    const now = read()
    target = targetOf(now)
    if (sameBotModelValues(now, target)) {
      return { outcome: 'unchanged', previous: now, current: now }
    }
    const refusal = guard.refusal()
    if (refusal) {
      return { outcome: 'refused', previous: now, current: now, reason: refusal }
    }
    return guard.expected && !sameBotModelValues(now, guard.expected)
      ? { outcome: 'skipped-changed', previous: now, current: now }
      : null
  }
  const decided = await host.serialize(sessionId, async () => {
    const left = admit()
    if (left) {
      return left
    }
    const before = read()
    if (host.agentRunning(sessionId)) {
      if (guard.expected) {
        return pendingLive(before, 'Its agent is running; run the restore again once it rests.')
      }
      const queued = queueLivePicks(host, caller, sessionId, before, target)
      if ('picks' in queued) {
        guard.intend?.(before, queued.applied)
      }
      return queued
    }
    const record = host.deps.store.getRecord(sessionId)
    const lease = record?.lease
    if (!record || !lease || lease.claimStatus !== 'released' || lease.ownerProcess !== null) {
      return {
        outcome: 'refused',
        previous: before,
        current: before,
        reason: 'Its agent is starting or stopping.'
      } satisfies BotModelChatWrite
    }
    // At rest the host is the record's only writer, and the next start replays what it holds.
    guard.intend?.(before, target)
    await host.deps.store.replaceSessionOptions({
      sessionId,
      fence: lease.runtimeFence,
      options: optionsWithBotModel(record.options, target),
      now: hostNow(host)
    })
    return { outcome: 'updated', previous: before, current: target } satisfies BotModelChatWrite
  })
  if ('picks' in decided) {
    return settleLivePicks(decided)
  }
  if (decided.outcome === 'updated') {
    host.reads.publishStatus(sessionId)
  }
  return decided
}

function pendingLive(before: BotModelValues, reason: string): BotModelChatWrite {
  return { outcome: 'pending-live', previous: before, current: before, reason }
}

/** What a write would do to a chat as it is now, for a dry run. */
export function plannedBotModelChatWrite(
  host: Pick<ChatHost, 'agentRunning'> | null,
  sessionId: string,
  before: BotModelValues,
  target: BotModelValues,
  restore: boolean
): 'planned' | 'pending-live' {
  const running = host?.agentRunning(sessionId) === true
  const clears = (['model', 'effort'] as const).some(
    (key) => target[key] === null && before[key] !== null
  )
  return running && (restore || clears) ? 'pending-live' : 'planned'
}

type QueuedPicks = {
  previous: BotModelValues
  /** What the picks write over `previous`, each key in the order queued. */
  applied: BotModelValues
  keys: readonly ('model' | 'effort')[]
  picks: ReturnType<ChatHost['setOption']>[]
}

/** A running chat's picks, as its composer sends them, queued from this step of its lane: like any
 *  pick, the latest one wins. A pick cannot take a key out, so one that held none waits to rest. */
function queueLivePicks(
  host: ChatHost,
  caller: StructuredAgentSessionCaller,
  sessionId: string,
  before: BotModelValues,
  target: BotModelValues
): QueuedPicks | BotModelChatWrite {
  const absent = (['model', 'effort'] as const).filter(
    (key) => target[key] === null && before[key] !== null
  )
  if (absent.length) {
    return pendingLive(
      before,
      `Its agent is running and clearing its ${absent.join(' and ')} waits for it to rest; run this again then.`
    )
  }
  // Model first, so an effort lands on the model it belongs to.
  const keys = (['model', 'effort'] as const).filter(
    (key) => target[key] !== null && target[key] !== before[key]
  )
  return {
    previous: before,
    applied: { ...before, ...Object.fromEntries(keys.map((key) => [key, target[key]])) },
    keys,
    picks: keys.map((key) => {
      const fields = { key, value: target[key]! }
      return host.setOption(caller, {
        ...fields,
        envelope: {
          sessionId,
          clientOperationId: createStructuredAgentSessionOperationId(randomUUID, hostNow(host)),
          expectedRuntimeFence: host.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? null,
          payloadFingerprint: computeAgentSessionPayloadFingerprint({
            method: 'agentSession.setOption',
            sessionId,
            fields
          })
        }
      })
    })
  }
}

/** What the picks themselves wrote, never a readback: a pick someone else made meanwhile is theirs. */
async function settleLivePicks(queued: QueuedPicks): Promise<BotModelChatWrite> {
  const results = await Promise.all(
    queued.picks.map((pick) =>
      pick.catch((error: unknown) => ({
        ok: false as const,
        refusal: { message: error instanceof Error ? error.message : String(error) }
      }))
    )
  )
  const current = { ...queued.previous }
  queued.keys.forEach((key, index) => {
    if (results[index]?.ok) {
      current[key] = queued.applied[key]
    }
  })
  const refused = results.find((result) => !result.ok)
  return refused && !refused.ok
    ? { outcome: 'refused', previous: queued.previous, current, reason: refused.refusal.message }
    : { outcome: 'updated', previous: queued.previous, current }
}
