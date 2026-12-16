import type { StructuredAgentSessionTargetSelection } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'

const lanes = new WeakMap<object, Map<string, Promise<void>>>()

// Seat creation must see either the old roster before a batch previews it or the committed default.
// Acquire sorted bot lanes before any room queue. The controller can wait for a room during deletion.
export function withBotDefaults<T>(
  owner: object,
  botIds: readonly string[],
  work: () => Promise<T>
): Promise<T> {
  const queue = lanes.get(owner) ?? new Map<string, Promise<void>>()
  lanes.set(owner, queue)
  const ids = [...new Set(botIds)].sort()
  const next = (index: number): Promise<T> =>
    index === ids.length
      ? work()
      : runKeyedSerializedOperation(queue, ids[index], () => next(index + 1))
  return next(0)
}

// A whole-bot switch commits defaults separately. Its deferred Home handoff, like a
// chat-only switch, must never publish a retained model over a newer bot setup.
export function botChatPick(
  scope: 'home' | 'side' | 'group',
  target: StructuredAgentSessionTargetSelection
): StructuredAgentSessionTargetSelection {
  return scope === 'home' ? { ...target, botChatOnly: true } : target
}
