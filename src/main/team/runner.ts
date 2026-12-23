import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { TeamLedger, type Delivery, type Answer } from './ledger'
import { postReceipt, serveJobs } from './worker'
import { recover, runTeamTurn } from './turn'

export async function runTeamHost(runtime: OrcaRuntimeService, path: string, signal: AbortSignal) {
  const hostId = process.env.ORCA_TEAM_HOST_ID?.trim()
  const allowed = new Set(
    process.env.ORCA_TEAM_BOT_IDS?.split(',')
      .map((id) => id.trim())
      .filter(Boolean)
  )
  if (!hostId || !allowed.size || signal.aborted) {
    return
  }
  const ledger = new TeamLedger(join(path, 'team-deliveries'))
  async function deliver(record: Delivery, scope: AbortSignal) {
    let wait = 1000
    while (!scope.aborted && record.receipt) {
      try {
        await postReceipt(record.runId, record.receipt)
        await ledger.closeRun(record.runId)
        return
      } catch {
        await delay(wait, undefined, { signal: scope }).catch(() => undefined)
        wait = Math.min(wait * 2, 30000)
      }
    }
  }
  async function finish(record: Delivery, end: Answer, scope: AbortSignal) {
    record.receipt = { ...end, leaseId: record.leaseId, resultId: randomUUID() }
    await ledger.update(record)
    await deliver(record, scope)
  }
  const restored = Promise.allSettled(
    (await ledger.pending()).map(async (record) => {
      if (record.receipt) {
        await deliver(record, signal)
      } else if (record.observed) {
        const recovered = await recover(
          runtime,
          record,
          AbortSignal.any([signal, AbortSignal.timeout(60000)])
        )
        if (recovered) {
          await finish(record, recovered, signal)
        }
      }
    })
  )
  try {
    await serveJobs(
      {
        hostId,
        list: () =>
          runtime.bots.enabled()
            ? runtime.bots
                .list()
                .filter((bot) => allowed.has(bot.id))
                .map((bot) => ({ localBotId: bot.id, displayName: bot.name, provider: bot.agent }))
            : [],
        execute: async (job, scope, progress) => {
          const result = await runTeamTurn(runtime, ledger, job, scope, progress)
          const record = await ledger.get(job.run.runId)
          if (!result) {
            await progress('needs_review')
            return
          }
          await finish(record, result, signal)
        }
      },
      signal
    )
  } finally {
    await restored
  }
}
