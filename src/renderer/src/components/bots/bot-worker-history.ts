import type {
  BotChatTreeChat,
  BotChatTreeWorker,
  BotWorkerAttempt
} from '../../../../shared/bots/bot-chat-tree'
import { botChatOfPick, type BotChatPersonPick } from '../../../../shared/bots/bot-chat-people'

type Attempt = BotChatTreeWorker & { dispatchId: string; attempt: BotWorkerAttempt }

function attemptTime(worker: Attempt): number {
  return worker.settledUndated ? worker.startedAt : (worker.settledAt ?? worker.startedAt)
}

export function workerHistory(
  chats: readonly BotChatTreeChat[],
  pick: BotChatPersonPick,
  since: number
) {
  const groups = new Map<string, Attempt[]>()
  const seen = new Set<string>()
  for (const chat of chats) {
    for (const row of botChatOfPick(pick, chat)?.finished ?? []) {
      if (!row.attempt || !row.dispatchId || seen.has(row.dispatchId)) {
        continue
      }
      seen.add(row.dispatchId)
      const attempts = groups.get(row.attempt.taskId) ?? []
      attempts.push({ ...row, dispatchId: row.dispatchId, attempt: row.attempt })
      groups.set(row.attempt.taskId, attempts)
    }
  }
  const split = new Map<string | undefined, number>()
  let completed = 0
  const tasks = [...groups.values()]
    .flatMap((attempts) => {
      // Multiple retries can settle in the same SQLite second.
      const byId = new Map(attempts.map((row) => [row.dispatchId, row]))
      function depth(row: Attempt): number {
        let count = 0
        let parent = row.attempt.retryOf
        while (parent && count < attempts.length) {
          count++
          parent = byId.get(parent)?.attempt.retryOf
        }
        return count
      }
      attempts.sort(
        (a, b) =>
          attemptTime(a) - attemptTime(b) || a.startedAt - b.startedAt || depth(a) - depth(b)
      )
      const last = attempts.at(-1)!
      const at = attemptTime(last)
      if (at < since) {
        return []
      }
      if (last.attempt.outcome === 'completed') {
        const model = last.attempt.providerReportedModel
        split.set(model, (split.get(model) ?? 0) + 1)
        completed++
      }
      const retries = attempts.filter((row) => row.attempt.retryOf).length
      const partial = attempts.some(({ attempt }) => attempt.retryOf && !byId.has(attempt.retryOf))
      return [{ last, attempts, at, retries, partial }]
    })
    .sort((a, b) => b.at - a.at)
  return { tasks, completed, split: [...split].sort((a, b) => b[1] - a[1]) }
}
