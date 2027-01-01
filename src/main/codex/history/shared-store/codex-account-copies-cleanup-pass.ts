import { findFilesWithAcl } from '../../../filesystem/macos-file-acl'
import { findOpenFiles } from '../../../filesystem/open-file-check'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import type { CleanUpCopiesArgs } from './codex-account-copies-cleanup-args'
import { emptyTally, type CopiesTally } from './codex-account-copies-tally'
import type { CodexAccountCopiesResponse } from './codex-account-copies-worker-protocol'

// One launch reads at most this much of the copies and their originals, whole files only; the
// rest waits for later launches, so a heavy history costs a few idle minutes spread over runs.
export const MAX_BYTES_PER_LAUNCH = 4 * 1024 ** 3
const MAX_MS_PER_LAUNCH = 3 * 60_000
// A step outside the locks that hasn't answered this long past its own deadline is on a hung disk.
const STEP_WAIT_MS = 60_000

/** What one launch's cleanup shares between its homes and batches. */
export type CopiesCleanupPass = {
  args: CleanUpCopiesArgs
  platform: NodeJS.Platform
  total: CopiesTally & { homes: number; maxHoldMs: number }
  deadline: number
  bytesLeft: number
  isMoved: (home: string) => boolean
  findOpen: typeof findOpenFiles
  findAcl: (paths: string[]) => Promise<Set<string> | null>
  pause: (ms: number) => Promise<void>
  /** Null when the step never answered: the run (its worker too) ends. */
  settle: <T>(work: Promise<T>, by?: number) => Promise<{ value: T } | null>
  warn: (answer: CodexAccountCopiesResponse, what: string) => void
}

/** Waits `ms`, or until the run is stopped. */
function pauseUnlessStopped(args: CleanUpCopiesArgs, ms: number): Promise<void> {
  if (args.shouldStop() || args.stopSignal?.aborted) {
    return Promise.resolve()
  }
  if (args.pause) {
    return args.pause(ms)
  }
  return new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      args.stopSignal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    timer.unref?.()
    args.stopSignal?.addEventListener('abort', done, { once: true })
  })
}

export function createCopiesCleanupPass(
  args: CleanUpCopiesArgs,
  platform: NodeJS.Platform
): CopiesCleanupPass {
  const stepWaitMs = args.stepWaitMs ?? STEP_WAIT_MS
  const total = { ...emptyTally(), homes: 0, maxHoldMs: 0 }
  return {
    args,
    platform,
    total,
    deadline: Date.now() + MAX_MS_PER_LAUNCH,
    bytesLeft: MAX_BYTES_PER_LAUNCH,
    isMoved: (home) => args.moveOutcome(home) === 'moved',
    findOpen: args.findOpen ?? findOpenFiles,
    // macOS: an ACL can let another user write without any mode bit, and lsof can't see them.
    findAcl: async (paths) =>
      platform === 'darwin' ? (args.findAcl ?? findFilesWithAcl)(paths) : new Set(),
    pause: (ms) => pauseUnlessStopped(args, ms),
    // A step that never answers ends this launch's run (the worker too); the next launch puts back
    // whatever it left in the trash.
    settle: async (work, by = Date.now()) => {
      const result = await withTimeoutResult(work, Math.max(0, by - Date.now()) + stepWaitMs)
      if (result.ok) {
        return { value: result.value }
      }
      void args.worker.stop()
      return null
    },
    warn: (answer, what) => {
      console.warn(
        `[codex-account-history] Old copies were not ${what}:`,
        answer.ok ? answer.op : answer.message
      )
      total.error += 1
    }
  }
}
