import { randomUUID } from 'node:crypto'
import { watch } from 'node:fs'
import { access, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { AcpBackgroundTaskStopBridge } from '../acp/launch/acp-instructions'

const KILL_DIR_NAME = 'job-kill'
const READY_FILE_NAME = 'ready'
const EVENTS_FILE_NAME = 'events.jsonl'
const DEFAULT_STOP_TIMEOUT_MS = 5_000
const POLL_INTERVAL_MS = 40
const MAX_BRIDGE_EVENTS_BYTES = 256 * 1024

const killResponseSchema = lazyZodSchema(() =>
  z.object({
    outcome: z.enum(['requested', 'killed', 'gone', 'refused']),
    error: z.string().optional()
  })
)

type DshKillOutcome = 'requested' | 'killed' | 'gone' | 'refused'

function killDir(launchDir: string): string {
  return join(launchDir, KILL_DIR_NAME)
}

function readyPath(launchDir: string): string {
  return join(killDir(launchDir), READY_FILE_NAME)
}

/** Path to the structured producer-origin DSH job event log inside the per-launch bridge directory. */
export function dshBridgeEventsPath(launchDir: string): string {
  return join(killDir(launchDir), EVENTS_FILE_NAME)
}

async function readKillResponse(filePath: string): Promise<DshKillOutcome | undefined> {
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch {
    return undefined
  }
  await unlink(filePath).catch(() => undefined)
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(raw)
  } catch {
    throw new Error('DSH returned an unreadable background job kill response')
  }
  const parsed = killResponseSchema.safeParse(parsedJson)
  if (!parsed.success) {
    throw new Error('DSH returned an invalid background job kill response')
  }
  return parsed.data.outcome
}

/** Per-launch host bridge that routes background-job Stop requests to DSH's Cordis `ctx.jobs`. */
export function createDshJobKillBridge(
  launchDir: string,
  timeoutMs = DEFAULT_STOP_TIMEOUT_MS
): AcpBackgroundTaskStopBridge {
  const dir = killDir(launchDir)
  const ready = readyPath(launchDir)
  return {
    bridgeDir: launchDir,
    probe: () =>
      access(ready).then(
        () => true,
        () => false
      ),
    stop: async ({ sessionId, taskId, signal }) => {
      if (signal?.aborted) {
        throw new Error('Background job stop was aborted')
      }
      const isReady = await access(ready).then(
        () => true,
        () => false
      )
      if (!isReady) {
        throw new Error('DSH background job kill bridge is unavailable')
      }
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const requestId = randomUUID()
      const tempReq = join(dir, `${requestId}.req.tmp`)
      const reqFile = join(dir, `${requestId}.req.json`)
      const resFile = join(dir, `${requestId}.res.json`)
      const payload = JSON.stringify({
        sessionId,
        jobId: taskId,
        reason: 'Stopped by user in Orca'
      })
      await writeFile(tempReq, payload, { mode: 0o600 })
      await rename(tempReq, reqFile)

      return await new Promise<DshKillOutcome>((resolve, reject) => {
        let settled = false
        let pollTimer: ReturnType<typeof setTimeout> | undefined
        let timeoutTimer: ReturnType<typeof setTimeout> | undefined
        let watcher: ReturnType<typeof watch> | undefined

        const cleanup = () => {
          if (pollTimer !== undefined) {
            clearTimeout(pollTimer)
            pollTimer = undefined
          }
          if (timeoutTimer !== undefined) {
            clearTimeout(timeoutTimer)
            timeoutTimer = undefined
          }
          if (nudgeTimer !== undefined) {
            clearTimeout(nudgeTimer)
            nudgeTimer = undefined
          }
          void unlink(wakeFile).catch(() => undefined)
          watcher?.close()
          watcher = undefined
          signal?.removeEventListener('abort', onAbort)
        }

        const finish = (outcome: DshKillOutcome) => {
          if (settled) {
            return
          }
          settled = true
          cleanup()
          resolve(outcome)
        }

        const fail = (error: Error) => {
          if (settled) {
            return
          }
          settled = true
          cleanup()
          void unlink(reqFile).catch(() => undefined)
          reject(error)
        }

        const onAbort = () => fail(new Error('Background job stop was aborted'))
        signal?.addEventListener('abort', onAbort, { once: true })

        let checking = false
        let nudges = 0
        let nudgeTimer: ReturnType<typeof setTimeout> | undefined
        const wakeFile = join(dir, `${requestId}.wake`)
        const scheduleNudge = () => {
          if (settled || nudges >= 4) {
            return
          }
          nudgeTimer = setTimeout(() => {
            nudgeTimer = undefined
            if (settled) {
              return
            }
            nudges += 1
            void writeFile(wakeFile, '', { mode: 0o600 })
              .then(() => unlink(wakeFile).catch(() => undefined))
              .catch(() => undefined)
              .finally(scheduleNudge)
          }, 250)
          nudgeTimer.unref?.()
        }

        const check = () => {
          if (settled || checking) {
            return
          }
          checking = true
          void readKillResponse(resFile)
            .then((outcome) => {
              checking = false
              if (outcome !== undefined) {
                finish(outcome)
              } else if (!settled) {
                pollTimer = setTimeout(check, POLL_INTERVAL_MS)
                pollTimer.unref?.()
              }
            })
            .catch((error: unknown) => {
              checking = false
              fail(error instanceof Error ? error : new Error(String(error)))
            })
        }

        try {
          watcher = watch(dir, () => check())
          watcher.on('error', () => {
            watcher?.close()
            watcher = undefined
          })
        } catch {
          // Polling timer still observes the response file if fs.watch is unavailable.
        }

        timeoutTimer = setTimeout(
          () => fail(new Error(`Timed out stopping DSH background job ${taskId}`)),
          timeoutMs
        )
        timeoutTimer.unref?.()
        scheduleNudge()
        check()
      })
    }
  }
}

/** Inline Cordis plugin snippet mounted inside DSH to execute Orca's per-job Stop requests and relay detached promotions. */
export function dshJobKillPluginSource(launchDir: string): string {
  const dir = JSON.stringify(killDir(launchDir))
  const ready = JSON.stringify(readyPath(launchDir))
  const eventsPath = JSON.stringify(dshBridgeEventsPath(launchDir))
  return `export function attachOrcaJobKillBridge(
  ctx,
  io = { appendFileSync, mkdirSync, watch, writeFileSync, readdir, readFile, rename, unlink, writeFile }
) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['jobs'], (jobCtx) => {
    const dir = ${dir}
    const ready = ${ready}
    const eventsPath = ${eventsPath}
    let closed = false
    let watcher
    let pollTimer
    let tmpRetryTimer
    let activeJobs = 0
    let burstUntil = Date.now() + 2000
    let eventBytes = 0
    const appendBridgeEvent = (record) => {
      if (closed) return
      const line = JSON.stringify(record) + '\\n'
      if (eventBytes + line.length > ${MAX_BRIDGE_EVENTS_BYTES}) return
      eventBytes += line.length
      try {
        io.appendFileSync(eventsPath, line, { mode: 0o600 })
      } catch {}
    }
    const writeResponse = async (reqId, body) => {
      const tmp = dir + '/' + reqId + '.res.tmp'
      const dest = dir + '/' + reqId + '.res.json'
      const payload = JSON.stringify(body)
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          await io.writeFile(tmp, payload, { mode: 0o600 })
          await io.rename(tmp, dest)
          return
        } catch {
          await io.unlink(tmp).catch(() => {})
          if (attempt < 2 && !closed) {
            await new Promise((resolve) => {
              const t = setTimeout(resolve, 20 * (attempt + 1))
              t.unref?.()
            })
          }
        }
      }
    }
    let draining = false
    let dirty = false
    const drain = async () => {
      if (closed) return
      if (draining) {
        dirty = true
        return
      }
      draining = true
      let hasPendingTmp = false
      try {
        do {
          dirty = false
          hasPendingTmp = false
          const entries = await io.readdir(dir).catch(() => [])
          for (const name of entries) {
            if (name.endsWith('.req.tmp')) {
              hasPendingTmp = true
              continue
            }
            if (!name.endsWith('.req.json')) continue
            const reqId = name.slice(0, -'.req.json'.length)
            const reqPath = dir + '/' + name
            let raw
            try {
              raw = await io.readFile(reqPath, 'utf8')
            } catch {
              continue
            }
            await io.unlink(reqPath).catch(() => {})
            let responseBody
            try {
              const req = JSON.parse(raw)
              if (typeof req?.jobId !== 'string' || !req.jobId || typeof req?.sessionId !== 'string' || !req.sessionId) {
                responseBody = { outcome: 'refused', error: 'invalid kill request' }
              } else {
                const reason = typeof req.reason === 'string' && req.reason ? req.reason : 'Stopped by user in Orca'
                const outcome = jobCtx.jobs.kill(req.jobId, req.sessionId, reason)
                responseBody = { outcome: outcome === 'requested' ? 'requested' : 'gone' }
              }
            } catch (error) {
              const code = error && typeof error === 'object' ? error.code : undefined
              responseBody =
                code === 'JOB_NOT_FOUND'
                  ? { outcome: 'gone' }
                  : { outcome: 'refused', error: String(error?.message || error) }
            }
            await writeResponse(reqId, responseBody)
            burstUntil = Date.now() + 2000
          }
        } while (dirty && !closed)
      } catch {
        // Never allow drain errors to leak unhandled rejections from watchers or timers.
      } finally {
        draining = false
        if (hasPendingTmp && !closed && tmpRetryTimer === undefined) {
          tmpRetryTimer = setTimeout(() => {
            tmpRetryTimer = undefined
            void safeDrain()
          }, 25)
          tmpRetryTimer.unref?.()
        }
        if (activeJobs > 0 || Date.now() < burstUntil) {
          schedulePoll()
        }
      }
    }
    const safeDrain = () => drain().catch(() => {})
    const schedulePoll = () => {
      if (closed || (activeJobs <= 0 && Date.now() >= burstUntil) || pollTimer !== undefined) return
      const delay = Date.now() < burstUntil ? 50 : 150
      pollTimer = setTimeout(() => {
        pollTimer = undefined
        void safeDrain().finally(schedulePoll)
      }, delay)
      pollTimer.unref?.()
    }
    const unsubscribe = jobCtx.jobs?.events?.subscribe?.({ owners: 'scope' }, (event) => {
      if (event.type === 'detached' && event.job && typeof event.job.id === 'string' && event.job.id) {
        const job = event.job
        const spillPaths = Array.isArray(job.output?.spillPaths)
          ? job.output.spillPaths.filter((p) => typeof p === 'string')
          : []
        appendBridgeEvent({
          type: 'detached',
          job: {
            id: job.id,
            ...(typeof job.owner === 'string' ? { owner: job.owner } : {}),
            ...(typeof job.kind === 'string' ? { kind: job.kind } : {}),
            ...(typeof job.label === 'string' ? { label: job.label } : {}),
            ...(typeof job.description === 'string' ? { description: job.description } : {}),
            ...(typeof job.status === 'string' ? { status: job.status } : {}),
            ...(typeof job.startedAt === 'number' ? { startedAt: job.startedAt } : {}),
            ...(spillPaths.length > 0 ? { spillPaths } : {})
          }
        })
      }
      if (event.type === 'registered' || event.type === 'detached') {
        activeJobs += 1
        schedulePoll()
      } else if (event.type === 'settled' || event.type === 'removed') {
        activeJobs = Math.max(0, activeJobs - 1)
      }
    })
    try {
      io.mkdirSync(dir, { recursive: true, mode: 0o700 })
      io.writeFileSync(ready, '', { mode: 0o600 })
      if (typeof jobCtx.jobs?.list === 'function') {
        try {
          activeJobs = jobCtx.jobs.list().filter((j) => j.status === 'running' || j.status === 'stopping').length
        } catch {}
      }
      watcher = io.watch(dir, () => { void safeDrain() })
      watcher.on('error', () => { watcher?.close(); watcher = undefined })
      void safeDrain()
      schedulePoll()
    } catch {}
    if (typeof jobCtx.effect === 'function') {
      jobCtx.effect(() => () => {
        closed = true
        unsubscribe?.()
        if (pollTimer !== undefined) clearTimeout(pollTimer)
        if (tmpRetryTimer !== undefined) clearTimeout(tmpRetryTimer)
        watcher?.close()
        void io.unlink(ready).catch(() => {})
      })
    }
  })
}`
}
