import type { CodexThreadReadPassOutcome } from '../index/codex-session-index-heal'
import { healCodexIndexPendingRollouts } from './codex-account-history-index'
import type { WslHistoryGuestSession } from './wsl-codex-history-guest'

type HealBatch = { id: number; signal: AbortSignal; names: readonly string[] }

export function wslHealFailureCacheScope(distro: string): string {
  return `wsl:${distro.trim().toLowerCase()}`
}

/** Both the Codex process and the publication lock live inside the existing guest session. */
export async function healWslCodexHistory(
  distro: string,
  storeHome: string,
  rollouts: readonly string[],
  session: WslHistoryGuestSession,
  signal: AbortSignal
): Promise<boolean> {
  let batch: HealBatch | undefined
  const runBatch = async (
    run: () => Promise<CodexThreadReadPassOutcome>,
    timeoutMs: number
  ): Promise<CodexThreadReadPassOutcome> => {
    const owner = new AbortController()
    const batchSignal = AbortSignal.any([signal, owner.signal])
    const request = session.request(
      { op: 'heal-open', storeHome, timeoutMs },
      {
        signal: batchSignal,
        timeoutMs: timeoutMs + 10_000,
        onPreempt: () => owner.abort()
      }
    )
    try {
      if (!(await request.ready) || batchSignal.aborted) {
        await request.result
        return 'stopped'
      }
      batch = { id: request.id, signal: batchSignal, names: [] }
      const outcome = await run()
      if (outcome !== 'completed' || batchSignal.aborted) {
        return 'stopped'
      }
      const cleared = await session.request(
        { op: 'heal-clear', batchId: batch.id, names: batch.names },
        { signal: batchSignal, timeoutMs: 30_000 }
      ).result
      const finished = await request.result
      return cleared.result === 'cleared' && finished.result === 'healed' && !batchSignal.aborted
        ? 'completed'
        : 'stopped'
    } finally {
      batch = undefined
      owner.abort()
      await request.result.catch(() => {})
    }
  }

  const healed = await healCodexIndexPendingRollouts({
    storeHome,
    rolloutNames: rollouts,
    clear: async (names) => {
      if (batch) {
        batch.names = names
      } else if (names.length > 0) {
        const cleared = await session.request(
          { op: 'heal-clear', names },
          { signal, timeoutMs: 30_000 }
        ).result
        if (cleared.result !== 'cleared') {
          signal.throwIfAborted()
          throw new Error('WSL history marker removal stopped')
        }
      }
    },
    options: {
      buildInvocation: (_home, timeoutMs) => ({
        command: '/bin/sh',
        args: [],
        cliPath: null,
        timeoutMs
      }),
      runSession: async (_invocation, body) => {
        const current = batch
        if (!current) {
          throw new Error('WSL history read needs an open heal batch')
        }
        await body({
          signal: current.signal,
          notify: () => {},
          request: async (_method, params) => {
            const threadId = params?.threadId
            if (typeof threadId !== 'string') {
              throw new Error('WSL history read needs a thread id')
            }
            const result = await session.request(
              { op: 'heal-read', batchId: current.id, threadId },
              { signal: current.signal }
            ).result
            if (result.result !== 'read') {
              throw new Error('WSL history read stopped')
            }
          }
        })
      },
      runBatch,
      failureCacheScope: wslHealFailureCacheScope(distro),
      shouldStop: () => signal.aborted || batch?.signal.aborted === true
    }
  })
  return healed && !signal.aborted
}
