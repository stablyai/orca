export function orderPRWatchOutcome<T>(
  outcomes: Map<string, Promise<unknown>>,
  prKey: string,
  run: () => Promise<T>
): Promise<T> {
  const result = (outcomes.get(prKey) ?? Promise.resolve()).then(run)
  const settled = result
    .catch(() => {})
    .finally(() => {
      if (outcomes.get(prKey) === settled) {
        outcomes.delete(prKey)
      }
    })
  outcomes.set(prKey, settled)
  return result
}

export class PRWatchSettlements {
  private readonly pending = new Set<ReadonlySet<string>>()

  has(prKey: string): boolean {
    return [...this.pending].some((keys) => keys.has(prKey))
  }

  async settle(
    verified: readonly PRVerifiedAction[],
    persist: () => Promise<void>,
    watch: (verifiedAction: PRVerifiedAction) => Promise<void>
  ): Promise<void> {
    const batch = new Set(verified.map(({ action }) => pullRequestKey(action)))
    this.pending.add(batch)
    try {
      await persist()
      for (const action of verified) {
        await watch(action)
      }
    } finally {
      this.pending.delete(batch)
    }
  }
}
import { pullRequestKey } from '../../../shared/native-chat/transcript/notices/native-chat-pull-request-event'
import type { PRVerifiedAction } from './pr-pending-action-types'
