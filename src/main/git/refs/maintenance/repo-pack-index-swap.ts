import { link, mkdir, readdir, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { hasErrorCode } from '../../../../shared/errors/errno-code'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { HeldLockIndexBlocker } from './repo-pack-index-held-lock-policy'
import type { StoreListing } from './repo-pack-index-listing'
import { PACK_INDEX_TIMEOUT_MS } from './repo-pack-index-state'
import {
  dropBrokenPackIndex,
  packIndexScratchPath,
  readIdentity,
  recordScratchOwner,
  type FileIdentity
} from './repo-pack-index-swap-recovery'
import { hasActiveGcPid } from './repo-pack-repack-guards'

// Git deletes a run's old packs in one pass, so a pack doomed during the swap is usually gone by then.
const SWAP_SETTLE_MS = 2_000
const LINK_BATCH = 256

type SwapArgs = {
  commonDir: string
  env: NodeJS.ProcessEnv
  signal: AbortSignal
  canWrite: () => boolean
}
export type SwapResult =
  | 'written'
  | 'rolled_back'
  | 'cancelled'
  | { blockedBy: HeldLockIndexBlocker }

// A later Git deletion can still break these until the run that was active at the swap ends.
const swappedDirectories = new Set<string>()

async function claimScratch(commonDir: string): Promise<string | undefined> {
  const scratch = packIndexScratchPath(commonDir)
  try {
    await mkdir(scratch)
  } catch (error) {
    if (hasErrorCode(error, 'EEXIST')) {
      return undefined
    }
    throw error
  }
  await recordScratchOwner(scratch)
  return scratch
}

async function buildIndex(
  scratch: string,
  directory: string,
  listing: StoreListing,
  args: SwapArgs
): Promise<string> {
  const scratchPacks = join(scratch, 'objects', 'pack')
  await mkdir(scratchPacks, { recursive: true })
  await mkdir(join(scratch, 'refs'))
  await writeFile(join(scratch, 'HEAD'), 'ref: refs/heads/none\n')
  await writeFile(join(scratch, 'config'), '[core]\n\trepositoryformatversion = 0\n\tbare = true\n')
  const files = listing.stems.flatMap((stem) => [`${stem}.pack`, `${stem}.idx`])
  for (let at = 0; at < files.length; at += LINK_BATCH) {
    args.signal.throwIfAborted()
    await Promise.all(
      files
        .slice(at, at + LINK_BATCH)
        .map((file) => symlink(join(directory, file), join(scratchPacks, file)))
    )
  }
  await gitExecFileAsync(['--git-dir', scratch, 'multi-pack-index', 'write'], {
    cwd: scratch,
    hostGit: true,
    env: args.env,
    admissionTier: 'background',
    timeout: PACK_INDEX_TIMEOUT_MS,
    signal: args.signal
  })
  const built = join(scratchPacks, 'multi-pack-index')
  // Packs that arrived during the build must look newer than this index next time.
  await utimes(built, listing.startedAt, listing.startedAt)
  return built
}

/**
 * Swap `built` in under Git's own index lock. Git gives up on a whole repack if it finds that lock
 * taken, so everything slow happens before or after.
 */
async function publishIndex(
  built: string,
  live: string,
  expected: FileIdentity
): Promise<HeldLockIndexBlocker | undefined> {
  const lock = `${live}.lock`
  try {
    await link(built, lock)
  } catch (error) {
    if (hasErrorCode(error, 'EEXIST')) {
      return 'index_busy'
    }
    throw error
  }
  let published = false
  try {
    // A changed index means Git published its own and may already be deleting packs.
    if ((await readIdentity(live)) === expected) {
      await rename(lock, live)
      published = true
    }
  } finally {
    if (!published) {
      await rm(lock, { force: true })
    }
  }
  return published ? undefined : 'store_changed'
}

export async function swapPackIndex(args: SwapArgs, listing: StoreListing): Promise<SwapResult> {
  const { commonDir, signal } = args
  const directory = join(commonDir, 'objects', 'pack')
  const live = join(directory, 'multi-pack-index')
  const scratch = await claimScratch(commonDir)
  if (!scratch) {
    return { blockedBy: 'index_busy' }
  }
  const isStoreIntact = async (): Promise<boolean> => {
    const names = new Set(await readdir(directory))
    return (
      !names.has('multi-pack-index.d') &&
      ![...names].some((name) => name.endsWith('.bitmap')) &&
      listing.stems.every((stem) => names.has(`${stem}.pack`) && names.has(`${stem}.idx`))
    )
  }
  try {
    let built: string
    try {
      built = await buildIndex(scratch, directory, listing, args)
    } catch (error) {
      if (signal.aborted) {
        return 'cancelled'
      }
      if (!(await isStoreIntact())) {
        return { blockedBy: 'store_changed' }
      }
      throw error
    }
    if (!(await isStoreIntact())) {
      return { blockedBy: 'store_changed' }
    }
    if (await hasActiveGcPid(commonDir)) {
      return { blockedBy: 'gc_running' }
    }
    if (signal.aborted || !args.canWrite()) {
      return 'cancelled'
    }
    const blockedBy = await publishIndex(built, live, listing.identity)
    if (blockedBy) {
      return { blockedBy }
    }
    swappedDirectories.add(directory)
    if (await dropBrokenPackIndex(directory)) {
      return 'rolled_back'
    }
    await delay(SWAP_SETTLE_MS, undefined, { signal }).catch(() => undefined)
    return (await dropBrokenPackIndex(directory)) ? 'rolled_back' : 'written'
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/** Recheck an index published during a maintenance run that may have deleted packs since. */
export async function recheckSwappedPackIndex(
  commonDir: string,
  isLockHeld: () => Promise<boolean>
): Promise<void> {
  const directory = join(commonDir, 'objects', 'pack')
  if (swappedDirectories.has(directory)) {
    const held = await isLockHeld()
    await dropBrokenPackIndex(directory)
    if (!held) {
      swappedDirectories.delete(directory)
    }
  }
}
