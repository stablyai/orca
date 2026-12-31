// Why: one remote reply holds at most 4 MiB, and this shares it with the rest of the call.
export const BOT_GROUP_REPLY_BUDGET = 1024 * 1024

export const replyBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value)) + 1

/** The leading items that fit one reply, at least one. */
export function leadingWithinReply<T>(items: readonly T[]): T[] {
  let bytes = 0
  const end = items.findIndex((item, index) => {
    bytes += replyBytes(item)
    return index > 0 && bytes > BOT_GROUP_REPLY_BUDGET
  })
  return end === -1 ? [...items] : items.slice(0, end)
}
