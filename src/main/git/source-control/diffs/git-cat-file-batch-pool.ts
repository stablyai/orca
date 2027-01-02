import { tmpdir } from 'node:os'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { gitReadOptionsForWorktree } from '../../command-runner/git-runtime-options'
import { offlineGitEnv } from '../../command-runner/git-environment/git-process-env'
import {
  pendingWslDirectGitReadEnvironment,
  resolveGitCommandAsync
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
  readHeadAndIndexStampForGitDir
} from '../input-stamps/worktree-diff-stamp'
import { findEnclosingGitDir, hasRelocatingGitEnv } from '../resolve-git-dir'
import {
  clearVerifiedGitDirCache,
  readFixedOidReplaceSafeStamp,
  verifyWorktreeGitDirOwnership,
  withDeadlineAndSignal
} from './git-cat-file-batch-ownership'
import { GitCatFileBatchWorker, type BatchBlobOutcome } from './git-cat-file-batch-worker'

const MAX_POOLED_WORKERS = 6
const TERMINATE_WAIT_MS = 2_000
const HOST_FS_PROBE_DEADLINE_MS = 2_000
const IMMUTABLE_HEX_OID_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i
const UNSAFE_BATCH_SPEC_RE = /[\r\n\0]/
const RELATIVE_CWD_SPEC_RE = /:\.\.?\//

const workers = new Map<string, GitCatFileBatchWorker>()
// Track both pooled and draining workers until their process closes so exit cleanup never orphans detached git.
const liveWorkers = new Set<GitCatFileBatchWorker>()
let mutablePoolGeneration = 0
let terminationGeneration = 0
let suspensionDepth = 0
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

/** Enforce MAX_POOLED_WORKERS across both pooled and still-draining live processes. */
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
    workers.get(oldestIdleKey)?.closeGracefully()
    workers.delete(oldestIdleKey)
  }
  return liveWorkers.size < MAX_POOLED_WORKERS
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

/** Evict and terminate every live pooled/draining worker; returns whether every live worker closed. */
export async function terminateAllGitCatFileBatchWorkers(): Promise<boolean> {
  mutablePoolGeneration += 1
  terminationGeneration += 1
  workers.clear()
  if (liveWorkers.size === 0) {
    return true
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, TERMINATE_WAIT_MS)
      timer.unref?.()
    })
    await Promise.race([
      Promise.allSettled(Array.from(liveWorkers, (worker) => worker.terminateNow())),
      deadline
    ])
  } finally {
    clearTimeout(timer)
  }
  return liveWorkers.size === 0
}

/** Suspend new batch worker spawns and drain existing workers; returns whether every live worker closed. */
export async function acquireGitCatFileBatchPoolSuspension(): Promise<{
  drained: boolean
  release: () => void
}> {
  suspensionDepth += 1
  let released = false
  const release = (): void => {
    if (!released) {
      released = true
      suspensionDepth = Math.max(0, suspensionDepth - 1)
    }
  }
  try {
    return { drained: await terminateAllGitCatFileBatchWorkers(), release }
  } catch (error) {
    release()
    throw error
  }
}

/** Suspend new batch worker spawns and drain existing workers for the duration of a worktree remove/move/pack-maintenance. */
export async function withGitCatFileBatchPoolSuspended<T>(run: () => Promise<T>): Promise<T> {
  const { release } = await acquireGitCatFileBatchPoolSuspension()
  try {
    return await run()
  } finally {
    release()
  }
}

export function shutdownGitCatFileBatchPool(): void {
  mutablePoolGeneration += 1
  terminationGeneration += 1
  clearVerifiedGitDirCache()
  for (const worker of Array.from(workers.values())) {
    worker.closeGracefully()
  }
  workers.clear()
}

type MutableStamp = Awaited<ReturnType<typeof readHeadAndIndexStampForGitDir>>

/** What a worker's answers depend on, read before it is used; null when Orca cannot prove they still hold. */
async function proveRepositoryInputs(params: {
  worktreePath: string
  spec: string
  isImmutableOid: boolean
  effectiveWsl: boolean
  routed: ReturnType<typeof routeLocalGitOptions>
  signal: AbortSignal | undefined
}): Promise<{
  located: Awaited<ReturnType<typeof findEnclosingGitDir>>
  mutableStamp: MutableStamp
  fixedOidReplaceStamp: Awaited<ReturnType<typeof readFixedOidReplaceSafeStamp>>
} | null> {
  const { worktreePath, spec, isImmutableOid, effectiveWsl, routed, signal } = params
  const hostProbe = <T>(promise: Promise<T>): Promise<T | null> =>
    withDeadlineAndSignal(promise, HOST_FS_PROBE_DEADLINE_MS, signal, null)
  // Single gitdir/commondir lookup feeds both mutable stamping and --git-dir spawning to avoid pointer-edit skew.
  const located =
    !effectiveWsl && !RELATIVE_CWD_SPEC_RE.test(spec)
      ? await hostProbe(findEnclosingGitDir(worktreePath, {}))
      : null
  if ((!isImmutableOid || (process.platform === 'win32' && !effectiveWsl)) && !located) {
    return null
  }

  const mutableStamp =
    !isImmutableOid && located
      ? await hostProbe(readHeadAndIndexStampForGitDir(located.gitDir))
      : null
  if (!isImmutableOid && (!mutableStamp || !canProveUnchangedByStamp(mutableStamp))) {
    return null
  }

  const fixedOidReplaceStamp =
    isImmutableOid && located
      ? await hostProbe(readFixedOidReplaceSafeStamp(located.commonDir))
      : null
  if (isImmutableOid && !effectiveWsl && located && fixedOidReplaceStamp === null) {
    return null
  }
  if (
    !effectiveWsl &&
    located &&
    !(await verifyWorktreeGitDirOwnership(worktreePath, located, routed))
  ) {
    return null
  }
  return { located, mutableStamp, fixedOidReplaceStamp }
}

/** The running worker for `key`, or a new one; null when its stamp is newer than ours or the pool is full. */
function pooledWorkerFor(
  key: string,
  command: ConstructorParameters<typeof GitCatFileBatchWorker>[0],
  mutableStamp: MutableStamp
): GitCatFileBatchWorker | null {
  const pooled = workers.get(key)
  if (pooled?.isDisposed) {
    workers.delete(key)
  } else if (pooled?.isExpired) {
    workers.delete(key)
    if (pooled.isIdle) {
      pooled.closeGracefully()
    }
  } else if (pooled && mutableStamp && pooled.mutableStamp !== mutableStamp.value) {
    // Never let a slower pre-await stamp evict a worker created from a newer stamp.
    if (pooled.mutableStampCapturedAtMs > mutableStamp.capturedAtMs) {
      return null
    }
    workers.delete(key)
    pooled.closeGracefully()
  } else if (pooled) {
    return pooled
  }
  if (!evictIdleWorkersForCapacity()) {
    return null
  }
  ensureProcessExitCleanup()
  const created = new GitCatFileBatchWorker(
    command,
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
  return created
}

export async function tryReadGitBlobFromBatchPool(params: {
  worktreePath: string
  oid: string | undefined
  spec: string
  maxBytes: number
  options: GitRuntimeOptions
}): Promise<BatchBlobOutcome> {
  const { worktreePath, oid, spec, maxBytes, options } = params
  if (
    suspensionDepth > 0 ||
    options.signal?.aborted ||
    UNSAFE_BATCH_SPEC_RE.test(spec) ||
    hasRelocatingGitEnv()
  ) {
    return { kind: 'fallback' }
  }
  const isImmutableOid = oid !== undefined && IMMUTABLE_HEX_OID_RE.test(oid)
  const mutableGenBefore = mutablePoolGeneration
  const termGenBefore = terminationGeneration
  let failureDistro: string | undefined

  try {
    const routed = routeLocalGitOptions(gitReadOptionsForWorktree(worktreePath, options))
    const initialDistro = wslDistroForCommand(worktreePath) ?? routed.wslDistro ?? undefined
    failureDistro = initialDistro
    // Disable fsmonitor so workers running from tmpdir() never attach watchman/fsmonitor--daemon to the OS temp dir.
    const rawBaseArgs = ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'cat-file', '--batch']
    const offlineRoute = () => ({ ...routed, env: offlineGitEnv() })

    if (initialDistro) {
      await admitWslGit({ ...routed, wslDistro: initialDistro })
    }
    await pendingWslDriveCheckoutGitRouting(rawBaseArgs, routed)
    await pendingWslDirectGitReadEnvironment(rawBaseArgs, routed)
    const probeResolved = await resolveGitCommandAsync(rawBaseArgs, offlineRoute(), false, true)
    const effectiveWsl = Boolean(probeResolved.wsl)
    failureDistro = probeResolved.wsl?.distro ?? (effectiveWsl ? initialDistro : undefined)

    // Host Node cannot reliably stamp WSL `.git/index` or `refs/replace`, so never pool mutable reads on WSL.
    if (!isImmutableOid && effectiveWsl) {
      return { kind: 'fallback' }
    }
    if (effectiveWsl) {
      await admitWslGit(failureDistro ? { ...routed, wslDistro: failureDistro } : routed)
    }

    const inputs = await proveRepositoryInputs({
      worktreePath,
      spec,
      isImmutableOid,
      effectiveWsl,
      routed,
      signal: options.signal
    })
    if (!inputs) {
      return { kind: 'fallback' }
    }
    const { located, mutableStamp, fixedOidReplaceStamp } = inputs

    const targetGitDir = located ? (isImmutableOid ? located.commonDir : located.gitDir) : null
    const baseArgs = targetGitDir
      ? [
          '--no-optional-locks',
          '-c',
          'core.fsmonitor=false',
          '--git-dir',
          targetGitDir,
          'cat-file',
          '--batch'
        ]
      : rawBaseArgs

    let resolved = await resolveGitCommandAsync(baseArgs, offlineRoute(), false, true)
    const environmentReady = prepareWindowsHostGitEnvironment(resolved, undefined, options.signal)
    if (environmentReady) {
      await environmentReady
      // Rebuild env after Windows PATH hydration so resolveGitCommandAsync sees the updated PATH.
      resolved = await resolveGitCommandAsync(baseArgs, offlineRoute(), false, true)
    }

    // WSL login-shell mode can emit rc banners onto stdout and corrupt binary batch framing.
    if (
      resolved.wsl &&
      (resolved.wslMode !== 'direct-git' || !isImmutableOid || targetGitDir !== null)
    ) {
      return { kind: 'fallback' }
    }
    if (process.platform === 'win32' && !resolved.wsl && targetGitDir === null) {
      return { kind: 'fallback' }
    }
    if (
      options.signal?.aborted ||
      suspensionDepth > 0 ||
      termGenBefore !== terminationGeneration ||
      (!isImmutableOid && mutableGenBefore !== mutablePoolGeneration)
    ) {
      return { kind: 'fallback' }
    }

    const spawnCommand = !resolved.wsl && targetGitDir ? { ...resolved, cwd: tmpdir() } : resolved

    const bucket = isImmutableOid ? 'imm' : 'mut'
    const key = `${bucket}::${JSON.stringify([spawnCommand.binary, spawnCommand.cwd ?? '', spawnCommand.args, fixedOidReplaceStamp ?? ''])}`

    const worker = pooledWorkerFor(key, spawnCommand, mutableStamp)
    if (!worker) {
      return { kind: 'fallback' }
    }
    return await worker.request(spec, maxBytes, options.signal)
  } catch (error) {
    if (failureDistro) {
      noteWslGitFailure({ wslDistro: failureDistro }, error)
    }
    return { kind: 'fallback' }
  }
}
