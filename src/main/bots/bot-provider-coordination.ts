import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'

const lanes = new WeakMap<object, Map<string, Promise<void>>>()

// Seat creation must see either the old roster before a batch previews it or the committed default.
// Always take a room's queue before these lanes, and acquire multiple bots in the same order.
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
