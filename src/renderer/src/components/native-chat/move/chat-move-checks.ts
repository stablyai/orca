import type { ChatMoveCheckResult } from '#shared/rpc-contract/chat-move/chat-move-check'

/** Asks each connected computer once. `keys` name a computer and its connection, so one that comes
 *  back is asked again, and an answer goes with the connection it was for. */
export function createChatMoveChecks(
  ask: (key: string, signal: AbortSignal) => Promise<ChatMoveCheckResult>,
  publish: (answers: ReadonlyMap<string, ChatMoveCheckResult>) => void
) {
  const open = new Map<string, AbortController>()
  let answers: ReadonlyMap<string, ChatMoveCheckResult> = new Map()
  const set = (next: ReadonlyMap<string, ChatMoveCheckResult>) => publish((answers = next))
  return {
    reach(keys: readonly string[]): void {
      const reachable = new Set(keys)
      let remaining: Map<string, ChatMoveCheckResult> | undefined
      for (const [key, asking] of open) {
        if (!reachable.has(key)) {
          asking.abort()
          open.delete(key)
          if (answers.has(key)) {
            remaining ??= new Map(answers)
            remaining.delete(key)
          }
        }
      }
      if (remaining) {
        set(remaining)
      }
      for (const key of reachable) {
        if (open.has(key)) {
          continue
        }
        const asking = new AbortController()
        open.set(key, asking)
        void ask(key, asking.signal).then((answer) => {
          if (!asking.signal.aborted) {
            set(new Map(answers).set(key, answer))
          }
        })
      }
    }
  }
}
