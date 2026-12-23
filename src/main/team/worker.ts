import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { Job } from '../../shared/team/contracts'
import { request, TeamHttpError } from './http'
import type { Receipt } from './ledger'

type BotListing = { localBotId: string; displayName: string; provider?: string }
type Phase = 'renew' | 'running' | 'needs_review'
export type Progress = (phase: Phase) => Promise<void>
export type WorkerOptions = {
  hostId: string
  list: () => BotListing[]
  execute: (job: Job, signal: AbortSignal, progress: Progress) => Promise<void>
}
const claimResult = lazyZodSchema(() => {
  const id = z.uuid()
  const message = z.object({
    roomId: id,
    messageId: id,
    seq: z.number().int(),
    authorId: id,
    authorName: z.string(),
    authorKind: z.enum(['human', 'agent']),
    text: z.string(),
    mentionIds: z.array(id),
    createdAt: z.string(),
    threadRootId: id.optional(),
    replyToId: id.optional(),
    sourceRunId: id.optional(),
    clientMessageId: id.optional()
  })
  return z.object({
    jobs: z
      .array(
        z.object({
          run: z.object({
            runId: id,
            agentId: id,
            roomId: id,
            triggerId: id,
            threadRootId: id.optional(),
            status: z.literal('claimed'),
            updatedAt: z.string()
          }),
          leaseId: id,
          leaseUntil: z.string(),
          localBotId: z.string(),
          sessionKey: z.string(),
          trigger: message,
          context: z.array(message),
          contextThrough: z.number().int(),
          omitted: z.number().int()
        })
      )
      .max(1)
  })
})
const base = 'http://127.0.0.1:8788/internal/v1'
export async function postReceipt(runId: string, receipt: Receipt) {
  try {
    await request(`${base}/runs/${runId}/finish`, 'POST', receipt)
  } catch (error) {
    if (!(error instanceof TeamHttpError && error.status === 409)) {
      throw error
    }
    console.warn('[team] result conflicts with a closed run', runId)
  }
}

export async function serveJobs(options: WorkerOptions, signal: AbortSignal) {
  const identity = { hostId: options.hostId, instanceId: randomUUID() }
  let ready = false
  async function heartbeat() {
    while (!signal.aborted) {
      try {
        await request(`${base}/heartbeat`, 'POST', { ...identity, bots: options.list() })
        ready = true
      } catch {
        ready = false
        console.warn('[team] host registration unavailable')
      }
      await delay(10000, undefined, { signal }).catch(() => undefined)
    }
  }
  async function processJob(job: Job) {
    const progress: Progress = async (phase) => {
      await request(`${base}/runs/${job.run.runId}/progress`, 'POST', {
        instanceId: identity.instanceId,
        leaseId: job.leaseId,
        phase
      })
    }
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(30 * 60 * 1000)])
    const done = new AbortController()
    async function renewLease() {
      const scope = AbortSignal.any([timeout, done.signal])
      let wait = 15000
      while (!scope.aborted) {
        await delay(wait, undefined, { signal: scope }).catch(() => undefined)
        if (scope.aborted) {
          return
        }
        try {
          await progress('renew')
          wait = 15000
        } catch (error) {
          if (error instanceof TeamHttpError && error.status === 409) {
            return
          }
          wait = Math.min(30000, wait * 2)
        }
      }
    }
    void renewLease()
    try {
      if (!options.list().some((bot) => bot.localBotId === job.localBotId)) {
        throw new Error('Agent no longer available')
      }
      await options.execute(job, timeout, progress)
    } catch {
      console.warn('[team] unable to verify turn', job.run.runId)
      await progress('needs_review').catch(() => undefined)
    } finally {
      done.abort()
    }
  }
  async function slot() {
    let claimId = randomUUID()
    let wait = 500
    while (!signal.aborted) {
      if (ready) {
        try {
          const response = await request(`${base}/claims`, 'POST', {
            ...identity,
            claimId
          })
          const { jobs } = claimResult.parse(response)
          claimId = randomUUID()
          const job = jobs[0]
          if (job && !signal.aborted) {
            wait = 500
            await processJob(job)
            continue
          }
        } catch {
          ready = false
        }
      }
      await delay(wait, undefined, { signal }).catch(() => undefined)
      wait = Math.min(wait * 1.5, ready ? 2000 : 5000)
    }
  }
  await Promise.all([heartbeat(), slot(), slot()])
}
