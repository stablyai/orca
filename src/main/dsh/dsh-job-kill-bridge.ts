import { randomUUID } from 'node:crypto'
import { watch } from 'node:fs'
import { access, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { AcpBackgroundTaskStopBridge } from '../acp/launch/acp-instructions'

const KILL_DIR_NAME = 'job-kill'
const READY_FILE_NAME = 'ready'
const DEFAULT_STOP_TIMEOUT_MS = 5_000
const POLL_INTERVAL_MS = 40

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
        check()
      })
    }
  }
}

/** Inline Cordis plugin snippet mounted inside DSH to execute Orca's per-job Stop requests via `ctx.jobs.kill`. */
export function dshJobKillPluginSource(launchDir: string): string {
  const dir = JSON.stringify(killDir(launchDir))
  const ready = JSON.stringify(readyPath(launchDir))
  return `function attachOrcaJobKillBridge(ctx) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['jobs'], (jobCtx) => {
    const dir = ${dir}
    const ready = ${ready}
    let closed = false
    let watcher
    let pollTimer
    let activeJobs = 0
    const writeResponse = async (reqId, body) => {
      const tmp = dir + '/' + reqId + '.res.tmp'
      const dest = dir + '/' + reqId + '.res.json'
      await writeFile(tmp, JSON.stringify(body), { mode: 0o600 })
      await rename(tmp, dest)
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
      try {
        do {
          dirty = false
          const entries = await readdir(dir).catch(() => [])
          for (const name of entries) {
            if (!name.endsWith('.req.json')) continue
            const reqId = name.slice(0, -'.req.json'.length)
            const reqPath = dir + '/' + name
            let raw
            try {
              raw = await readFile(reqPath, 'utf8')
            } catch {
              continue
            }
            await unlink(reqPath).catch(() => {})
            try {
              const req = JSON.parse(raw)
              if (typeof req?.jobId !== 'string' || !req.jobId || typeof req?.sessionId !== 'string' || !req.sessionId) {
                await writeResponse(reqId, { outcome: 'refused', error: 'invalid kill request' })
                continue
              }
              const reason = typeof req.reason === 'string' && req.reason ? req.reason : 'Stopped by user in Orca'
              const outcome = jobCtx.jobs.kill(req.jobId, req.sessionId, reason)
              await writeResponse(reqId, { outcome: outcome === 'requested' ? 'requested' : 'gone' })
            } catch (error) {
              const code = error && typeof error === 'object' ? error.code : undefined
              if (code === 'JOB_NOT_FOUND') {
                await writeResponse(reqId, { outcome: 'gone' })
              } else {
                await writeResponse(reqId, { outcome: 'refused', error: String(error?.message || error) })
              }
            }
          }
        } while (dirty && !closed)
      } finally {
        draining = false
      }
    }
    const schedulePoll = () => {
      if (closed || activeJobs <= 0 || pollTimer !== undefined) return
      pollTimer = setTimeout(() => {
        pollTimer = undefined
        void drain().finally(schedulePoll)
      }, 150)
      pollTimer.unref?.()
    }
    const unsubscribe = jobCtx.jobs?.events?.subscribe?.({ owners: 'scope' }, (event) => {
      if (event.type === 'registered' || event.type === 'detached') {
        activeJobs += 1
        schedulePoll()
      } else if (event.type === 'settled' || event.type === 'removed') {
        activeJobs = Math.max(0, activeJobs - 1)
      }
    })
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeFileSync(ready, '', { mode: 0o600 })
      watcher = watch(dir, () => { void drain() })
      watcher.on('error', () => { watcher?.close(); watcher = undefined })
      void drain()
    } catch {}
    if (typeof jobCtx.effect === 'function') {
      jobCtx.effect(() => () => {
        closed = true
        unsubscribe?.()
        if (pollTimer !== undefined) clearTimeout(pollTimer)
        watcher?.close()
        void unlink(ready).catch(() => {})
      })
    }
  })
}`
}
