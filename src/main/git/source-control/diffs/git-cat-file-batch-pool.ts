import { tmpdir } from 'node:os'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { gitReadOptionsForWorktree } from '../../command-runner/git-runtime-options'
import {
  pendingWslDirectGitReadEnvironment,
  resolveGitCommand
} from '../../command-runner/host-routing/git-command-resolution'
import { pendingWslDriveCheckoutGitRouting } from '../../command-runner/host-routing/wsl-drive-checkout-git-routing'
import { prepareWindowsHostGitEnvironment } from '../../command-runner/host-routing/windows-host-git-environment'
import { routeLocalGitOptions } from '../../command-runner/host-routing/local-git-runtime-route'
import { readWorktreeHeadAndIndexStamp } from '../input-stamps/worktree-diff-stamp'
import { GitCatFileBatchWorker, type BatchBlobOutcome } from './git-cat-file-batch-worker'

const MAX_POOLED_WORKERS = 6
const IMMUTABLE_HEX_OID_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i
const UNSAFE_BATCH_SPEC_RE = /[\r\n\0]/

const workers = new Map<string, GitCatFileBatchWorker>()
let exitHookRegistered = false

function ensureProcessExitCleanup(): void {
  if (exitHookRegistered) {
    return
  }
  exitHookRegistered = true
  process.once('exit', () => {
    for (const worker of Array.from(workers.values())) {
      worker.forceKillSync()
    }
    workers.clear()
  })
}

function evictOverflowWorkers(): void {
  if (workers.size < MAX_POOLED_WORKERS) {
    return
  }
  let oldestIdleKey: string | null = null
  let oldestIdleMs = Number.POSITIVE_INFINITY
  for (const [key, worker] of workers) {
    if (worker.isIdle && worker.lastUsedMs < oldestIdleMs) {
      oldestIdleMs = worker.lastUsedMs
      oldestIdleKey = key
    }
  }
  if (oldestIdleKey) {
    workers.get(oldestIdleKey)?.closeGracefully()
    workers.delete(oldestIdleKey)
  }
}

export function invalidateMutableGitCatFileBatchWorkers(): void {
  for (const [key, worker] of Array.from(workers.entries())) {
    if (worker.mutableStamp !== null) {
      workers.delete(key)
      worker.closeGracefully()
    }
  }
}

export function shutdownGitCatFileBatchPool(): void {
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
  const mutableStamp = isImmutableOid
    ? null
    : await readWorktreeHeadAndIndexStamp(worktreePath, options)
  if (!isImmutableOid && mutableStamp === null) {
    return { kind: 'fallback' }
  }

  const routed = routeLocalGitOptions(gitReadOptionsForWorktree(worktreePath, options))
  // Pass -C <cwd> with neutral working directory on native Windows so pooled git.exe never locks worktree removal.
  const baseArgs = ['--no-optional-locks', 'cat-file', '--batch']
  const checkoutRoutingReady = pendingWslDriveCheckoutGitRouting(baseArgs, routed)
  if (checkoutRoutingReady) {
    await checkoutRoutingReady
  }
  const readEnvironmentReady = pendingWslDirectGitReadEnvironment(baseArgs, routed)
  if (readEnvironmentReady) {
    await readEnvironmentReady
  }
  let resolved = resolveGitCommand(baseArgs, routed, false, true)
  const envReady = prepareWindowsHostGitEnvironment(resolved, undefined, options.signal)
  if (envReady) {
    await envReady
  }
  resolved = resolveGitCommand(baseArgs, routed, false, true)
  // WSL login-shell mode can emit rc banners onto stdout and corrupt binary batch framing.
  if (resolved.wsl && resolved.wslMode !== 'direct-git') {
    return { kind: 'fallback' }
  }
  const spawnCommand =
    process.platform === 'win32' && !resolved.wsl && resolved.cwd
      ? { ...resolved, args: ['-C', resolved.cwd, ...resolved.args], cwd: tmpdir() }
      : resolved

  const bucket = isImmutableOid ? 'imm' : 'mut'
  const key = `${bucket}::${JSON.stringify([spawnCommand.binary, spawnCommand.cwd ?? '', spawnCommand.args])}`

  let worker = workers.get(key)
  if (worker && (worker.isDisposed || (!isImmutableOid && worker.mutableStamp !== mutableStamp))) {
    workers.delete(key)
    worker.closeGracefully()
    worker = undefined
  }
  if (!worker) {
    evictOverflowWorkers()
    ensureProcessExitCleanup()
    const created = new GitCatFileBatchWorker(spawnCommand, undefined, mutableStamp, () => {
      if (workers.get(key) === created) {
        workers.delete(key)
      }
    })
    workers.set(key, created)
    worker = created
  }

  return worker.request(spec, maxBytes, options.signal)
}
