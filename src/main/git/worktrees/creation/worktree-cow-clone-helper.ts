import { randomBytes } from 'node:crypto'
import { access, constants, mkdir, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { currentWorkerEntryLayout } from '../../../worker-threads/worker-thread-entry-path'
import {
  hashMachineIdentityTag,
  readCowTemplateMachineIdentity
} from './worktree-cow-config-fingerprint'

const HELPER_EXECUTABLE = 'orca-worktree-cow-clone'
const COW_PROBE_TIMEOUT_MS = 5_000
const COW_CLONE_TIMEOUT_MS = 180_000
const DEVICE_PAIR_CACHE_MAX = 128
const DEVICE_PAIR_CACHE_TTL_MS = 5 * 60_000
const MAX_CONCURRENT_COW_WORKTREE_CLONES = 3

let activeCowWorktreeClones = 0
const cowWorktreeCloneWaiters: (() => void)[] = []

async function acquireCowWorktreeCloneSlot(signal?: AbortSignal): Promise<() => void> {
  signal?.throwIfAborted()
  if (activeCowWorktreeClones < MAX_CONCURRENT_COW_WORKTREE_CLONES) {
    activeCowWorktreeClones += 1
  } else {
    await new Promise<void>((resolveSlot, rejectSlot) => {
      const onWake = () => {
        signal?.removeEventListener('abort', onAbort)
        resolveSlot()
      }
      const onAbort = () => {
        const index = cowWorktreeCloneWaiters.indexOf(onWake)
        if (index !== -1) {
          cowWorktreeCloneWaiters.splice(index, 1)
        }
        rejectSlot(signal?.reason ?? new Error('Aborted'))
      }
      cowWorktreeCloneWaiters.push(onWake)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const next = cowWorktreeCloneWaiters.shift()
    if (next) {
      // Hand the released slot directly to the woken waiter so concurrency never exceeds the cap.
      next()
    } else {
      activeCowWorktreeClones = Math.max(0, activeCowWorktreeClones - 1)
    }
  }
}

const EX_UNSUPPORTED = 10
const EX_EXISTS = 11
const EX_INDEX_UNSUPPORTED = 12

export type CowSupportKind = 'apfs' | 'reflink' | null
export type CowCloneTreeOutcome = 'cloned' | 'exists' | 'unsupported'
export type CowCloneWorktreeOutcome = 'cloned' | 'exists' | 'unsupported' | 'index-unsupported'

let helperPathOverride: string | null = null
let resolvedHelperPathPromise: Promise<string | null> | null = null

type DevicePairCacheEntry = {
  kind: CowSupportKind
  expiresAt: number
}

const devicePairCache = new Map<string, DevicePairCacheEntry>()

export function isCowHelperSupportedPlatform(
  platform: NodeJS.Platform = process.platform
): boolean {
  return platform === 'darwin' || platform === 'linux'
}

export async function resolveWorktreeCowHelperPath(): Promise<string | null> {
  if (!isCowHelperSupportedPlatform()) {
    return null
  }
  if (helperPathOverride !== null) {
    return helperPathOverride
  }
  resolvedHelperPathPromise ??= locateWorktreeCowHelperPath()
  return resolvedHelperPathPromise
}

async function locateWorktreeCowHelperPath(): Promise<string | null> {
  // Packaged apps trust only their own bundled resources/bin binary; never fall through to cwd.
  try {
    const layout = currentWorkerEntryLayout(__dirname)
    if (layout.isPackaged) {
      // orcad is packaged without Electron resources; its helpers sit beside the server entry.
      const root = layout.resourcesPath ?? getAppEnvironment().getAppPath()
      const packaged = join(root, 'bin', HELPER_EXECUTABLE)
      await access(packaged, constants.X_OK)
      return packaged
    }
  } catch {
    return null
  }
  // Dev/test builds resolve strictly relative to this source or bundled module, never process.cwd().
  const devCandidates = [
    resolve(__dirname, '../../../../../native/worktree-cow-clone/.build', HELPER_EXECUTABLE),
    resolve(__dirname, '../../native/worktree-cow-clone/.build', HELPER_EXECUTABLE)
  ]
  for (const candidate of devCandidates) {
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {
      // Try next relative layout.
    }
  }
  return null
}

function readCachedDevicePair(key: string): CowSupportKind | undefined {
  const entry = devicePairCache.get(key)
  if (!entry) {
    return undefined
  }
  if (entry.expiresAt <= Date.now()) {
    devicePairCache.delete(key)
    return undefined
  }
  devicePairCache.delete(key)
  devicePairCache.set(key, entry)
  return entry.kind
}

function writeCachedDevicePair(key: string, kind: CowSupportKind): void {
  devicePairCache.delete(key)
  devicePairCache.set(key, { kind, expiresAt: Date.now() + DEVICE_PAIR_CACHE_TTL_MS })
  while (devicePairCache.size > DEVICE_PAIR_CACHE_MAX) {
    const oldest = devicePairCache.keys().next()
    if (oldest.done) {
      break
    }
    devicePairCache.delete(oldest.value)
  }
}

/** Probe whether srcPath and dstParentDir share a CoW-capable volume; cached per device pair. */
export async function probeCowSupport(
  srcPath: string,
  dstParentDir: string
): Promise<CowSupportKind> {
  const helper = await resolveWorktreeCowHelperPath()
  if (!helper) {
    return null
  }
  let cacheKey: string | null = null
  try {
    const [srcStat, dstStat] = await Promise.all([stat(srcPath), stat(dstParentDir)])
    if (srcStat.dev !== dstStat.dev) {
      return null
    }
    cacheKey = `${srcStat.dev}:${dstStat.dev}`
    const cached = readCachedDevicePair(cacheKey)
    if (cached !== undefined) {
      return cached
    }
  } catch {
    return null
  }

  try {
    const result = await runProcess({
      program: helper,
      args: ['probe', srcPath, dstParentDir],
      timeoutMs: COW_PROBE_TIMEOUT_MS
    })
    const out = result.stdout.trim()
    const kind: CowSupportKind =
      result.code === 0 && (out === 'apfs' || out === 'reflink') ? out : null
    if (cacheKey) {
      writeCachedDevicePair(cacheKey, kind)
    }
    return kind
  } catch {
    return null
  }
}

async function buildCowStagePath(dstPath: string, stageParentDir?: string): Promise<string> {
  const machineTag = hashMachineIdentityTag(await readCowTemplateMachineIdentity())
  const nonce = randomBytes(8).toString('hex')
  const name = machineTag
    ? `.orca-cow-stage.${process.pid}.${machineTag}.${nonce}`
    : `.orca-cow-stage.${process.pid}.${nonce}`
  if (stageParentDir) {
    const ensured = await mkdir(stageParentDir, { recursive: true }).then(
      () => true,
      () => false
    )
    if (ensured) {
      return join(stageParentDir, name)
    }
  }
  return `${dstPath}${name}`
}

export async function cloneTreeWithCowHelper(
  srcPath: string,
  dstPath: string,
  timeoutMs = COW_CLONE_TIMEOUT_MS,
  stageParentDir?: string
): Promise<CowCloneTreeOutcome> {
  const helper = await resolveWorktreeCowHelperPath()
  if (!helper) {
    return 'unsupported'
  }
  // On Linux, pass a caller-owned stage path (preferring .orca-preparing) so crashes never pollute the worktree.
  const stageDir =
    process.platform === 'linux' ? await buildCowStagePath(dstPath, stageParentDir) : null
  const argv = stageDir
    ? ['clone-tree', srcPath, dstPath, '--stage-dir', stageDir]
    : ['clone-tree', srcPath, dstPath]
  let published = false
  try {
    const result = await runProcess({
      program: helper,
      args: argv,
      timeoutMs
    })
    if (result.code === 0) {
      published = true
      return 'cloned'
    }
    if (result.code === EX_EXISTS) {
      return 'exists'
    }
    if (result.code === EX_UNSUPPORTED) {
      return 'unsupported'
    }
    throw new Error(
      `orca-worktree-cow-clone clone-tree failed (exit ${String(result.code)}): ${result.stderr.trim()}`
    )
  } finally {
    if (stageDir && !published) {
      await rm(stageDir, { recursive: true, force: true }).catch(() => {})
    }
  }
}

export async function cloneWorktreeWithCowHelper(args: {
  templateDir: string
  dstDir: string
  stageParentDir?: string
  gitFileContent: string
  srcIndex: string
  dstIndex: string
  hashLen?: 20 | 32
  signal?: AbortSignal
  timeoutMs?: number
}): Promise<CowCloneWorktreeOutcome> {
  const helper = await resolveWorktreeCowHelperPath()
  if (!helper) {
    return 'unsupported'
  }
  const releaseSlot = await acquireCowWorktreeCloneSlot(args.signal)
  // Pass a caller-owned stage path (preferring .orca-preparing) so abort/crash cleanup reaps partials.
  const stageDir = await buildCowStagePath(args.dstDir, args.stageParentDir)
  const argv = [
    'clone-worktree',
    args.templateDir,
    args.dstDir,
    args.gitFileContent,
    args.srcIndex,
    args.dstIndex,
    '--stage-dir',
    stageDir,
    ...(args.hashLen === 32 ? ['--hash-len', '32'] : [])
  ]
  let published = false
  try {
    const result = await runProcess({
      program: helper,
      args: argv,
      signal: args.signal,
      timeoutMs: args.timeoutMs ?? COW_CLONE_TIMEOUT_MS
    })
    if (result.code === 0) {
      published = true
      return 'cloned'
    }
    if (result.code === EX_EXISTS) {
      return 'exists'
    }
    if (result.code === EX_UNSUPPORTED) {
      return 'unsupported'
    }
    if (result.code === EX_INDEX_UNSUPPORTED) {
      return 'index-unsupported'
    }
    throw new Error(
      `orca-worktree-cow-clone clone-worktree failed (exit ${String(result.code)}): ${result.stderr.trim()}`
    )
  } finally {
    releaseSlot()
    if (!published) {
      await rm(stageDir, { recursive: true, force: true }).catch(() => {})
    }
  }
}

export function _setWorktreeCowHelperPathForTests(path: string | null): void {
  helperPathOverride = path
  resolvedHelperPathPromise = null
  devicePairCache.clear()
}
