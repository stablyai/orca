import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import { createSshOperationAbortError } from '../../ssh/connection/ssh-exec-options'
import {
  startWslCommandLoop,
  WSL_COMMAND_LOOP_UNSUPPORTED_GUEST_EXITS,
  wslCommandLoopMarker,
  type WslCommandLoop
} from './wsl-command-loop'

export type WslCommandLoopPool = {
  /** A channel on an idle loop, or null when the caller should start its own wsl.exe. */
  run(command: string, signal?: AbortSignal): Promise<RemoteCommandChannel | null>
  /**
   * Whether an idle live loop answered a no-op sent now (within `timeoutMs`); false, starting
   * nothing, when no loop is idle. See wsl-running-witness.
   */
  witness(timeoutMs: number): Promise<boolean>
  dispose(): void
}

export type WslCommandLoopPoolOptions = {
  /** Starts `wsl.exe --exec sh -c <loop script> <argv0> <marker>`. */
  spawnLoop: (marker: string) => ChildProcessWithoutNullStreams
  /** Concurrent commands beyond this run on their own wsl.exe, as before. */
  maxLoops?: number
  idleMs?: number
  /** A guest that cannot answer the self-test in time falls back to one wsl.exe per command. */
  readyTimeoutMs?: number
  /**
   * Waits before each later self-test after one that timed out or whose wsl.exe ended (a cold boot
   * can outlast the first). One entry per retry; once they run out the pool stays direct.
   */
  retryBackoffMs?: readonly number[]
  now?: () => number
  /**
   * Whether a spawnLoop throw refuses every wsl.exe for now (a stop fence, a cancelled connect). The
   * caller's own start meets the same refusal, so it neither counts as a failed self-test nor sticks.
   */
  spawnRefused?: (error: unknown) => boolean
  /**
   * A loop's wsl.exe ended unasked, during its self-test or after (see onUnrequestedExit): the
   * distro may have stopped under it. Runs before the pool hands back the failure or starts a
   * replacement, so a stop fence refuses the next wsl.exe even before any other note of the stop.
   */
  onUnrequestedLoopExit?: () => void
  /**
   * Awaited before a command starts a new loop's wsl.exe (spawnLoop itself is synchronous); a
   * rejection fails the command. `requestedAt`: when the command asked for it (performance.now()).
   * null when nothing needs proving: no await, so same-tick commands share one new loop as before.
   */
  proveSpawn?: (requestedAt: number) => Promise<void> | null
  /** While true, the last live loop outlives its idle timeout (a witness that the distro runs). */
  keepWarm?: () => boolean
}

/** A cold first boot can outlast the self-test; later uses retry it at most twice, spaced out. */
export const WSL_COMMAND_LOOP_RETRY_BACKOFF_MS: readonly number[] = [30_000, 120_000]

/** Whether a failed self-test could pass later: a timeout or an ended wsl.exe, not a guest without the tools. */
function selfTestFailureIsTransient(error: unknown): boolean {
  if (error instanceof Error && 'loopExitCode' in error) {
    const code = error.loopExitCode
    return !(typeof code === 'number' && WSL_COMMAND_LOOP_UNSUPPORTED_GUEST_EXITS.includes(code))
  }
  return true
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

export function createWslCommandLoopPool(options: WslCommandLoopPoolOptions): WslCommandLoopPool {
  const maxLoops = options.maxLoops ?? 4
  const idleMs = options.idleMs ?? 5_000
  const readyTimeoutMs = options.readyTimeoutMs ?? 15_000
  const loops = new Set<WslCommandLoop>()
  const reserved = new Set<WslCommandLoop>()
  const idleTimers = new Map<WslCommandLoop, ReturnType<typeof setTimeout>>()
  const retryBackoffMs = options.retryBackoffMs ?? WSL_COMMAND_LOOP_RETRY_BACKOFF_MS
  const now = options.now ?? Date.now
  const spawnRefused = options.spawnRefused ?? isAbortError
  // Sticky: a guest without mktemp/base64, or a wsl.exe that cannot keep a loop, stays direct.
  let unavailable = false
  // After a transient self-test failure, commands run direct until this time. Why no timer: a retry
  // only starts inside run(), for a command that is about to start a wsl.exe anyway (E9).
  let retryAt = 0
  let transientFailures = 0
  // Until a new loop passes its self-test (first use, after a failure, or once no live loop is
  // left, whether it idled out or died with its distro) one command probes the guest and the rest
  // run direct, so a cold boot costs one loop wsl.exe and one timeout, not one per command. The
  // cost: the first wave after each idle period has one prober while the others run direct.
  let verified = false
  let selfTestsInFlight = 0
  // Counts new loops that passed their self-test; a failure from one started before the latest
  // pass is stale. Reusing a ready loop proves nothing about a new one, so it does not count.
  let passes = 0
  let disposed = false

  const noteSelfTestFailure = (error: unknown, passesAtStart: number): void => {
    if (!selfTestFailureIsTransient(error)) {
      unavailable = true
      return
    }
    // A loop proved working after this self-test began: the guest is up, so keep using loops.
    if (passesAtStart !== passes) {
      return
    }
    // Concurrent self-tests of one cold boot fail together; they count as one attempt.
    if (now() < retryAt) {
      return
    }
    verified = false
    const wait = retryBackoffMs[transientFailures]
    transientFailures += 1
    if (wait === undefined) {
      unavailable = true
    } else {
      retryAt = now() + wait
    }
  }

  const retire = (loop: WslCommandLoop): void => {
    clearTimeout(idleTimers.get(loop))
    idleTimers.delete(loop)
    loops.delete(loop)
    reserved.delete(loop)
    loop.end()
    // No live loop left: nothing proves the guest any more, and it may stop (or restart) before the
    // next command, so that one probes again. An idle retire ends a loop that is still alive.
    if (![...loops].some((other) => other.alive)) {
      verified = false
    }
  }

  const create = (): WslCommandLoop => {
    const marker = wslCommandLoopMarker()
    const loop = startWslCommandLoop(options.spawnLoop(marker), marker)
    loops.add(loop)
    loop.onUnrequestedExit(() => options.onUnrequestedLoopExit?.())
    loop.onIdle(() => {
      if (disposed) {
        retire(loop)
        return
      }
      armIdleRetire(loop)
    })
    return loop
  }

  const armIdleRetire = (loop: WslCommandLoop): void => {
    const timer = setTimeout(() => {
      const lastLive = ![...loops].some((other) => other !== loop && other.alive)
      if (!disposed && lastLive && loop.alive && options.keepWarm?.()) {
        armIdleRetire(loop)
        return
      }
      retire(loop)
    }, idleMs)
    timer.unref?.()
    idleTimers.set(loop, timer)
  }

  const hasIdleLoop = (): boolean =>
    [...loops].some((loop) => loop.alive && !loop.busy && !reserved.has(loop))

  const reserve = (): { loop: WslCommandLoop; created: boolean } | null => {
    for (const loop of loops) {
      if (!loop.alive) {
        retire(loop)
      } else if (!loop.busy && !reserved.has(loop)) {
        clearTimeout(idleTimers.get(loop))
        idleTimers.delete(loop)
        reserved.add(loop)
        return { loop, created: false }
      }
    }
    if (loops.size >= maxLoops) {
      return null
    }
    let loop: WslCommandLoop
    try {
      loop = create()
    } catch (error) {
      // The caller's own wsl.exe start reports the real failure; a refusal (stop fence, abort)
      // passes with it, so later commands may use loops again.
      if (!spawnRefused(error)) {
        unavailable = true
      }
      return null
    }
    reserved.add(loop)
    return { loop, created: true }
  }

  return {
    async run(command, signal) {
      if (unavailable || disposed || now() < retryAt || (!verified && selfTestsInFlight > 0)) {
        return null
      }
      if (signal?.aborted) {
        throw createSshOperationAbortError()
      }
      // Dead loops are retired by reserve() below, so they leave room for a new one.
      const liveLoops = [...loops].filter((loop) => loop.alive).length
      const proving =
        !hasIdleLoop() && liveLoops < maxLoops ? options.proveSpawn?.(performance.now()) : null
      if (proving) {
        await proving
        // Another command may have started a self-test (or the pool gone) meanwhile.
        if (unavailable || disposed || now() < retryAt || (!verified && selfTestsInFlight > 0)) {
          return null
        }
        if (signal?.aborted) {
          throw createSshOperationAbortError()
        }
      }
      const reservation = reserve()
      if (!reservation) {
        return null
      }
      const { loop, created } = reservation
      const passesAtStart = passes
      selfTestsInFlight += 1
      try {
        await waitReady(loop, readyTimeoutMs, signal)
      } catch (error) {
        retire(loop)
        loop.kill()
        if (signal?.aborted) {
          throw createSshOperationAbortError()
        }
        noteSelfTestFailure(error, passesAtStart)
        return null
      } finally {
        selfTestsInFlight -= 1
      }
      if (created) {
        passes += 1
        verified = true
        transientFailures = 0
        retryAt = 0
      }
      reserved.delete(loop)
      // Disposed during the self-test: the transport is gone, so write nothing to the loop.
      if (disposed || !loop.alive || loop.busy) {
        retire(loop)
        return null
      }
      return loop.run(command)
    },
    async witness(timeoutMs) {
      const loop = disposed
        ? undefined
        : [...loops].find((idle) => idle.alive && !idle.busy && !reserved.has(idle))
      if (!loop) {
        return false
      }
      clearTimeout(idleTimers.get(loop))
      idleTimers.delete(loop)
      const channel = loop.run(':')
      channel.resume()
      channel.stderr.resume()
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), timeoutMs)
        timer.unref?.()
        channel.once('exit', (code: number | null) => {
          clearTimeout(timer)
          resolve(code === 0)
        })
        channel.once('error', () => {
          clearTimeout(timer)
          resolve(false)
        })
      })
    },
    dispose() {
      disposed = true
      for (const loop of loops) {
        if (!loop.busy) {
          retire(loop)
        }
      }
    }
  }
}

function waitReady(loop: WslCommandLoop, timeoutMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => finish(new Error('The WSL command loop did not start')),
      timeoutMs
    )
    const onAbort = (): void => finish(createSshOperationAbortError())
    const finish = (error?: Error): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    loop.ready.then(() => finish(), finish)
  })
}
