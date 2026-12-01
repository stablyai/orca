import type { OrchestrationEntryCaller } from '../runtime/orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { BotWorkerConcurrencyPolicy } from '../runtime/orchestration/db/worker-dispatch/bot-worker-concurrency'

/** Scopes a remote coordinating Bot's ID under its peer pairing so it never collides with local Bots. */
export function peerBotScopeId(peerFingerprint: string, botId: string): string {
  return `peer:${peerFingerprint}:${botId}`
}

function resolvePeerRunForStart(
  db: OrchestrationDb,
  args: {
    callerSession?: OrchestrationEntryCaller
    creatorDispatchId?: string
    followUpOf?: string | null
    retryOf?: string | null
    runId?: string | null
  }
) {
  if (args.callerSession?.kind === 'peer') {
    return db.getPeerRun(args.callerSession.peerRun.run_id) ?? args.callerSession.peerRun
  }
  if (args.runId) {
    const byRun = db.getPeerRun(args.runId)
    if (byRun) {
      return byRun
    }
  }
  for (const id of [args.creatorDispatchId, args.followUpOf, args.retryOf]) {
    if (!id) {
      continue
    }
    const runId = db.getDispatchContextById(id)?.run_id
    if (runId) {
      const byDispatchRun = db.getPeerRun(runId)
      if (byDispatchRun) {
        return byDispatchRun
      }
    }
  }
  return undefined
}

/** Resolves a Bot concurrency policy propagated over a peer-run pairing, even when no local Bot exists. */
export function resolvePeerBotWorkerPolicy(
  db: OrchestrationDb,
  args: {
    callerSession?: OrchestrationEntryCaller
    creatorDispatchId?: string
    followUpOf?: string | null
    retryOf?: string | null
    runId?: string | null
    reuseTerminal?: BotWorkerConcurrencyPolicy['reuseTerminal']
  }
): BotWorkerConcurrencyPolicy | undefined {
  const peerRun = resolvePeerRunForStart(db, args)
  if (!peerRun?.bot_id) {
    return undefined
  }
  return {
    botId: peerBotScopeId(peerRun.peer_fingerprint, peerRun.bot_id),
    botLabel: peerRun.bot_label ?? undefined,
    limit: peerRun.bot_worker_limit ?? undefined,
    peerLimitLookup: {
      peerFingerprint: peerRun.peer_fingerprint,
      peerBotId: peerRun.bot_id,
      peerRunId: peerRun.run_id
    },
    reuseTerminal: args.reuseTerminal
  }
}
