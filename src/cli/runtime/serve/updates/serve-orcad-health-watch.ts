import type { EventEmitter } from 'node:events'
import { parseServeSupervisorMessage } from '../../../../shared/remote-runtime/serve-supervisor/serve-update-handoff'
import { serveSignalExitError } from '../startup/serve-signal-exit-diagnostic'
import { trackServeChild, untrackServeChild } from '../supervision/serve-supervised-stop'
import { SERVE_CHILD_FORCE_KILL_GRACE_MS } from './serve-update-supervisor'
import { resolveOrcadUpdateHealthTimeoutMs } from './serve-orcad-tarball-update'

export type OrcadPendingUpdateHealthWatch = {
  targetVersion: string
  timeoutMs?: number
  onHealthFailure: (reason: string) => Promise<void> | void
  onInterrupted?: () => Promise<void> | void
}

export type HealthWatchedChild = Pick<EventEmitter, 'on' | 'off' | 'once'> & {
  readonly pid?: number
  kill: (signal?: NodeJS.Signals | number) => boolean
}

/** Monitor a freshly updated orcad child until it reports healthy over IPC, or trigger rollback on crash/timeout. */
export function waitForOrcadChildWithHealthCheck(
  child: HealthWatchedChild,
  watch: OrcadPendingUpdateHealthWatch
): Promise<number> {
  return new Promise((resolveWait, rejectWait) => {
    const forwardsHangup = process.platform === 'linux'
    const forwardedSignals = new Set<NodeJS.Signals>()
    const timeoutMs = watch.timeoutMs ?? resolveOrcadUpdateHealthTimeoutMs()
    let healthy = false
    let failedReason: string | null = null
    let childSettled = false
    let forceKillTimer: ReturnType<typeof setTimeout> | null = null
    let readyTimer: ReturnType<typeof setTimeout> | null = null

    const terminateChild = (): void => {
      if (childSettled) {
        return
      }
      child.kill('SIGTERM')
      forceKillTimer ??= setTimeout(() => child.kill('SIGKILL'), SERVE_CHILD_FORCE_KILL_GRACE_MS)
    }

    const forwardSignal = (signal: NodeJS.Signals): void => {
      // Cancel the readiness deadline once an operator stop is forwarded so graceful shutdown cannot turn into a false rollback.
      if (readyTimer) {
        clearTimeout(readyTimer)
        readyTimer = null
      }
      if (process.platform !== 'win32') {
        forwardedSignals.add(signal)
        child.kill(signal)
      }
      forceKillTimer ??= setTimeout(() => child.kill('SIGKILL'), SERVE_CHILD_FORCE_KILL_GRACE_MS)
    }

    const tracked = { pid: child.pid ?? null, stop: () => forwardSignal('SIGTERM') }

    const handleMessage = (value: unknown): void => {
      const message = parseServeSupervisorMessage(value)
      if (!message || healthy || failedReason !== null) {
        return
      }
      if (readyTimer) {
        clearTimeout(readyTimer)
        readyTimer = null
      }
      if (message.version !== watch.targetVersion) {
        failedReason = `Replacement reported version ${message.version}; expected ${watch.targetVersion}.`
        terminateChild()
        return
      }
      healthy = true
    }

    const cleanup = (): void => {
      untrackServeChild(tracked)
      process.off('SIGINT', forwardSignal)
      process.off('SIGTERM', forwardSignal)
      if (forwardsHangup) {
        process.off('SIGHUP', forwardSignal)
      }
      if (typeof child.off === 'function') {
        child.off('message', handleMessage)
      }
      if (forceKillTimer) {
        clearTimeout(forceKillTimer)
      }
      if (readyTimer) {
        clearTimeout(readyTimer)
      }
    }

    process.on('SIGINT', forwardSignal)
    process.on('SIGTERM', forwardSignal)
    if (forwardsHangup) {
      process.on('SIGHUP', forwardSignal)
    }
    if (typeof child.on === 'function') {
      child.on('message', handleMessage)
    }
    trackServeChild(tracked)

    readyTimer = setTimeout(() => {
      if (!healthy && failedReason === null) {
        failedReason = `Updated server did not report healthy on version ${watch.targetVersion} within ${timeoutMs}ms.`
        terminateChild()
      }
    }, timeoutMs)

    const handleExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      childSettled = true
      cleanup()
      // orcad handles SIGTERM/SIGINT cleanly, so a forwarded stop before any health failure cancels the attempt.
      const stopForwarded = forwardedSignals.size > 0
      const interruptedByStop = stopForwarded && failedReason === null
      const finish = (): void => {
        if (typeof code === 'number' || stopForwarded) {
          resolveWait(code ?? 0)
          return
        }
        if (!healthy) {
          resolveWait(1)
          return
        }
        rejectWait(serveSignalExitError(signal))
      }
      if (!healthy && interruptedByStop) {
        if (!watch.onInterrupted) {
          finish()
          return
        }
        void Promise.resolve(watch.onInterrupted())
          .catch((error: unknown) => {
            process.stderr.write(
              `[serve] could not release interrupted health-check attempt: ${String(error)}\n`
            )
          })
          .finally(finish)
        return
      }
      if (!healthy) {
        const reason =
          failedReason ??
          (signal
            ? `Updated server exited on signal ${signal} before completing its health check.`
            : `Updated server exited with code ${String(code ?? 1)} before completing its health check.`)
        void Promise.resolve(watch.onHealthFailure(reason))
          .catch((error: unknown) => {
            process.stderr.write(`[serve] could not roll back failed update: ${String(error)}\n`)
          })
          .finally(finish)
        return
      }
      finish()
    }

    child.once('error', (error) => {
      childSettled = true
      cleanup()
      child.off('exit', handleExit)
      void Promise.resolve(
        watch.onHealthFailure(`Could not start updated server: ${error.message}`)
      )
        .catch(() => undefined)
        .finally(() => rejectWait(error))
    })
    child.once('exit', handleExit)
  })
}
