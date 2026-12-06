import { tmpdir } from 'node:os'
import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { gitReadOptionsForWorktree } from '../../command-runner/git-runtime-options'
import {
  pendingWslDirectGitReadEnvironment,
  resolveGitCommand
} from '../../command-runner/host-routing/git-command-resolution'
import { pendingWslDriveCheckoutGitRouting } from '../../command-runner/host-routing/wsl-drive-checkout-git-routing'
import { prepareWindowsHostGitEnvironment } from '../../command-runner/host-routing/windows-host-git-environment'
import {
  admitWslGit,
  noteWslGitFailure,
  routeLocalGitOptions
} from '../../command-runner/host-routing/local-git-runtime-route'
import {
  canProveUnchangedByStamp,
  readWorktreeHeadAndIndexStamp
} from '../input-stamps/worktree-diff-stamp'
import { findEnclosingGitDir } from '../resolve-git-dir'
import { GitCatFileBatchWorker, type BatchBlobOutcome } from './git-cat-file-batch-worker'

const MAX_POOLED_WORKERS = 6
const TERMINATE_WAIT_MS = 2_000
const IMMUTABLE_HEX_OID_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i
const UNSAFE_BATCH_SPEC_RE = /[\r\n\0]/
const RELATIVE_CWD_SPEC_RE = /:\.\.?\//

const workers = new Map<string, GitCatFileBatchWorker>()
// Track both pooled and draining workers until their process closes so exit cleanup never orphans detached git.
const liveWorkers = new Set<GitCatFileBatchWorker>()
let mutablePoolGeneration = 0
let exitHookRegistered = false

function ensureProcessExitCleanup(): void {
  if (exitHookRegistered) {
    return
  }
  exitHookRegistered = true
  process.once('exit', () => {
    for (const worker of Array.from(liveWorkers)) {
      worker.forceKillSync()
    }
    workers.clear()
    liveWorkers.clear()
  })
}

function evictIdleWorkersForCapacity(): boolean {
  while (workers.size >= MAX_POOLED_WORKERS) {
    let oldestIdleKey: string | null = null
    let oldestIdleMs = Number.POSITIVE_INFINITY
    for (const [key, worker] of workers) {
      if (worker.isIdle && worker.lastUsedMs < oldestIdleMs) {
        oldestIdleMs = worker.lastUsedMs
        oldestIdleKey = key
      }
    }
    if (!oldestIdleKey) {
      return false
    }
    const evicted = workers.get(oldestIdleKey)
    workers.delete(oldestIdleKey)
    evicted?.closeGracefully()
  }
  return true
}

export function invalidateMutableGitCatFileBatchWorkers(): void {
  mutablePoolGeneration += 1
  for (const [key, worker] of Array.from(workers.entries())) {
    if (worker.mutableStamp !== null) {
      workers.delete(key)
      worker.closeGracefully()
    }
  }
}

/** Synchronously evict and terminate every live pooled/draining worker so worktree removal/move hits no Windows handle locks. */
export async function terminateAllGitCatFileBatchWorkers(): Promise<void> {
  mutablePoolGeneration += 1
  workers.clear()
  const targets = Array.from(liveWorkers)
  if (targets.length === 0) {
    return
  }
  const waits = targets.map((worker) => worker.terminateNow())
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      Promise.allSettled(waits),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, TERMINATE_WAIT_MS)
        timer.unref?.()
      })
    ])
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
  }
}

export function shutdownGitCatFileBatchPool(): void {
  mutablePoolGeneration += 1
  for (const worker of Array.from(workers.values())) {
    worker.closeGracefully()
  }
  workers.clear()
}

export async function tryReadGitBlobFromBatchPool(params: {
  worktreePath: string
  oid: string | undefined
  spec: string
  maxBytes: number
  options: GitRuntimeOptions
}): Promise<BatchBlobOutcome> {
  const { worktreePath, oid, spec, maxBytes, options } = params
  if (options.signal?.aborted || UNSAFE_BATCH_SPEC_RE.test(spec)) {
    return { kind: 'fallback' }
  }
  const isImmutableOid = oid !== undefined && IMMUTABLE_HEX_OID_RE.test(oid)
  const generationBefore = mutablePoolGeneration

  try {
    const routed = routeLocalGitOptions(gitReadOptionsForWorktree(worktreePath, options))
    const usesWsl = Boolean(routed.wslDistro || wslDistroForCommand(worktreePath))

    const rawBaseArgs = ['--no-optional-locks', 'cat-file', '--batch']
    if (usesWsl) {
      if (!isImmutableOid) {
        return { kind: 'fallback' }
      }
      const preAdmission = admitWslGit(routed)
      if (preAdmission) {
        await preAdmission
      }
    }
    const checkoutRoutingReady = pendingWslDriveCheckoutGitRouting(rawBaseArgs, routed)
    if (checkoutRoutingReady) {
      await checkoutRoutingReady
    }
    const readEnvironmentReady = pendingWslDirectGitReadEnvironment(rawBaseArgs, routed)
    if (readEnvironmentReady) {
      await readEnvironmentReady
    }
    const probeResolved = resolveGitCommand(rawBaseArgs, routed, false, true)
    const effectiveWsl = usesWsl || probeResolved.wsl

    // Host Node cannot reliably stamp WSL `.git/index`, so never pool mutable reads on WSL.
    if (!isImmutableOid && effectiveWsl) {
      return { kind: 'fallback' }
    }

    if (effectiveWsl) {
      const effectiveDistro = routed.wslDistro ?? wslDistroForCommand(worktreePath) ?? undefined
      const admission = admitWslGit(
        effectiveDistro ? { ...routed, wslDistro: effectiveDistro } : routed
      )
      if (admission) {
        await admission
      }
    }

    const mutableStamp = isImmutableOid
      ? null
      : await readWorktreeHeadAndIndexStamp(worktreePath, routed)
    if (!isImmutableOid && (!mutableStamp || !canProveUnchangedByStamp(mutableStamp))) {
      return { kind: 'fallback' }
    }

    // Resolve gitdir/commondir for non-WSL repos so workers pass --git-dir from tmpdir() without locking worktree cwd
    // and immutable reads from subdirectories share one worker per repository.
    const located =
      !effectiveWsl && !RELATIVE_CWD_SPEC_RE.test(spec)
        ? await findEnclosingGitDir(worktreePath, {})
        : null
    if (process.platform === 'win32' && !effectiveWsl && !located) {
      return { kind: 'fallback' }
    }

    const targetGitDir = located ? (isImmutableOid ? located.commonDir : located.gitDir) : null
    const baseArgs = targetGitDir
      ? ['--no-optional-locks', '--git-dir', targetGitDir, 'cat-file', '--batch']
      : rawBaseArgs

    let resolved = resolveGitCommand(baseArgs, routed, false, true)
    const envReady = prepareWindowsHostGitEnvironment(resolved, undefined, options.signal)
    if (envReady) {
      await envReady
    }
    resolved = resolveGitCommand(baseArgs, routed, false, true)

    // WSL login-shell mode can emit rc banners onto stdout and corrupt binary batch framing.
    if (
      resolved.wsl &&
      (resolved.wslMode !== 'direct-git' || !isImmutableOid || targetGitDir !== null)
    ) {
      return { kind: 'fallback' }
    }
    if (options.signal?.aborted) {
      return { kind: 'fallback' }
    }
    if (!isImmutableOid && generationBefore !== mutablePoolGeneration) {
      return { kind: 'fallback' }
    }

    const spawnCommand = !resolved.wsl && targetGitDir ? { ...resolved, cwd: tmpdir() } : resolved

    const bucket = isImmutableOid ? 'imm' : 'mut'
    const key = `${bucket}::${JSON.stringify([spawnCommand.binary, spawnCommand.cwd ?? '', spawnCommand.args])}`

    let worker = workers.get(key)
    if (worker) {
      if (worker.isDisposed) {
        workers.delete(key)
        worker = undefined
      } else if (!isImmutableOid && mutableStamp && worker.mutableStamp !== mutableStamp.value) {
        // Never let a slower pre-await stamp evict a worker created from a newer stamp.
        if (worker.mutableStampCapturedAtMs > mutableStamp.capturedAtMs) {
          return { kind: 'fallback' }
        }
        workers.delete(key)
        worker.closeGracefully()
        worker = undefined
      }
    }
    if (!worker) {
      if (!evictIdleWorkersForCapacity()) {
        return { kind: 'fallback' }
      }
      ensureProcessExitCleanup()
      const created = new GitCatFileBatchWorker(
        spawnCommand,
        undefined,
        mutableStamp ? mutableStamp.value : null,
        mutableStamp ? mutableStamp.capturedAtMs : 0,
        () => {
          if (workers.get(key) === created) {
            workers.delete(key)
          }
        },
        () => {
          liveWorkers.delete(created)
        }
      )
      liveWorkers.add(created)
      workers.set(key, created)
      worker = created
    }

    return await worker.request(spec, maxBytes, options.signal)
  } catch (error) {
    const routed = routeLocalGitOptions(gitReadOptionsForWorktree(worktreePath, options))
    noteWslGitFailure(routed, error)
    return { kind: 'fallback' }
  }
}
