import type { RemoteRunLinkRow } from '../../db/remote-owned/remote-run-links'
import { callRemoteOwnedServer, type RemoteOwnedRuntime } from './remote-owned-calls'
import {
  acquireRemoteFollowUpSlotHold,
  effectivePeerBotConcurrency,
  listOpenRemoteRunLinksByEnvironmentForBot,
  resolveBotConcurrencyPolicyById,
  shouldSyncRemoteBotAllowance
} from './remote-bot-concurrency'

const ALLOWANCE_SYNC_TIMEOUT_MS = 5_000

/**
 * Best-effort refresh of paired servers' remaining shared-quota allowance for `botId`. Sends a
 * lightweight `orchestration.workerList` call carrying the updated `peerRun.botConcurrency` header
 * whenever the allowance for a paired server changed (or when `force` is set on a Bot limit edit).
 */
export async function syncRemoteBotConcurrencyAllowances(
  runtime: RemoteOwnedRuntime,
  botId: string | null | undefined,
  options?: { excludeEnvironmentId?: string; force?: boolean }
): Promise<void> {
  if (!botId || !runtime.bots) {
    return
  }
  const db = runtime.getOrchestrationDb()
  const policy = resolveBotConcurrencyPolicyById(runtime, db, botId)
  if (!policy) {
    return
  }
  const links = listOpenRemoteRunLinksByEnvironmentForBot(db, botId, options?.excludeEnvironmentId)
  if (links.length === 0) {
    return
  }
  await Promise.allSettled(
    links.map(async (link) => {
      const effective = effectivePeerBotConcurrency(db, link.environment_id, policy)
      if (
        !effective ||
        !shouldSyncRemoteBotAllowance(
          db,
          link.environment_id,
          botId,
          effective.limit ?? null,
          options?.force
        )
      ) {
        return
      }
      await callRemoteOwnedServer(runtime, link, {
        method: 'orchestration.workerList',
        params: { limit: 1 },
        timeoutMs: ALLOWANCE_SYNC_TIMEOUT_MS,
        whileLink: ['open'],
        botConcurrency: effective
      })
    })
  )
}

/**
 * Enforces the coordinating Bot's concurrency limit around a forwarded remote `orchestration.send`
 * follow-up and refreshes other paired servers' remaining quota once the call finishes.
 */
export async function withRemoteFollowUpSlotHold<T>(
  runtime: RemoteOwnedRuntime,
  link: RemoteRunLinkRow,
  method: string,
  dispatchId: string | undefined,
  run: () => Promise<T>
): Promise<T> {
  const hold =
    method === 'orchestration.send'
      ? acquireRemoteFollowUpSlotHold(runtime, runtime.getOrchestrationDb(), {
          dispatchId,
          environmentId: link.environment_id
        })
      : undefined
  try {
    return await run()
  } finally {
    if (hold) {
      hold.release()
      void syncRemoteBotConcurrencyAllowances(runtime, hold.botId, {
        excludeEnvironmentId: link.environment_id
      })
    }
  }
}
