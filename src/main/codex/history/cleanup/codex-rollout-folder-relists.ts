import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { setTimeout as delay } from 'node:timers/promises'
import { createCodexRolloutFolderStamps } from './codex-rollout-folder-stamps'
import { createNestedWslLinkProbe, statFolderUnlessAbsent } from './codex-rollout-path-probes'

const RELISTS_PER_SWEEP = 25
// Bounds per-sweep re-list work caused by our own unlinks in recent dated and archived folders.
const OWN_UNLINKS_PER_SWEEP = 64

/** A real sessions or archived_sessions folder. */
export type CodexRolloutRoot = { path: string; archive: boolean }

export type RelistListingResult = { ok: boolean; sawNewEntry: boolean }
export type RelistOutcome = 'ok' | 'relistCap' | 'incomplete'
export type RefreshBlockState = 'ok' | 'blocked' | 'checkTargetFolders'

/** Each home's real rollout roots, once each; `complete` is false when one couldn't be resolved. */
export async function resolveCodexRolloutRoots(
  homes: readonly string[],
  visited: Set<string>
): Promise<{ roots: CodexRolloutRoot[]; complete: boolean }> {
  let complete = true
  const roots: CodexRolloutRoot[] = []
  for (const home of homes) {
    for (const name of ['sessions', 'archived_sessions']) {
      try {
        const path = await realpath(join(home, name))
        if (!visited.has(path)) {
          visited.add(path)
          roots.push({ path, archive: name !== 'sessions' })
        }
      } catch (error) {
        complete &&= isDefinitiveAbsence(error)
      }
    }
  }
  return { roots, complete }
}

export type CodexRolloutFolderRelists = {
  /** Stats what a full walk of this root lists: run the returned stamp once that walk succeeded. */
  beforeWalk(root: CodexRolloutRoot, dates: readonly string[][]): Promise<() => void>
  /**
   * The folders a new or newly archived rollout lands in, below roots already walked. Waits first
   * until a changed one would list settled, so one change is listed once: call it before reading
   * anything else, so nothing read earlier goes stale during the wait.
   */
  settle(roots: readonly CodexRolloutRoot[], dates: readonly string[][]): Promise<string[]>
  /**
   * Whether every folder settle names is still current: a fork written into one already read, while
   * later files were still being read, would otherwise go unseen. Call it last.
   */
  unchanged(roots: readonly CodexRolloutRoot[], dates: readonly string[][]): Promise<boolean>
  /** Whether a refresh or recent-folder unlink would now be refused by the sweep caps. */
  blocked(
    roots: readonly CodexRolloutRoot[],
    dates: readonly string[][],
    targetFolders?: readonly string[]
  ): Promise<RefreshBlockState>
  /** Lists a folder again when it changed; own unlinks only spend external budget on new entries. */
  relist(
    folder: string,
    list: (folder: string) => Promise<RelistListingResult>
  ): Promise<RelistOutcome>
  /** Records folders unlinked for one rollout; tracked folders count against the own-unlink cap. */
  noteOwnUnlink(folders: readonly string[]): void
  isTracked(folder: string): boolean
  report(): void
}

/**
 * Re-listing a folder is O(entries): a sweep re-lists at most RELISTS_PER_SWEEP externally changed
 * folders and unlinks at most OWN_UNLINKS_PER_SWEEP rollouts in tracked recent/archived folders;
 * later candidates in those folders wait for the next sweep while older dated folders proceed.
 */
export function createCodexRolloutFolderRelists(signal?: AbortSignal): CodexRolloutFolderRelists {
  const stamps = createCodexRolloutFolderStamps()
  const trackedFolders = new Set<string>()
  const ownMutated = new Set<string>()
  let left = RELISTS_PER_SWEEP
  let ownUnlinksLeft = OWN_UNLINKS_PER_SWEEP
  let refused = 0
  let ownRefused = 0

  /** Today's dated folders and the archive, skipping any below a link into WSL. */
  const foldersOf = async (roots: readonly CodexRolloutRoot[], dates: readonly string[][]) => {
    const linked = createNestedWslLinkProbe()
    const folders: string[] = []
    for (const root of roots) {
      for (const parts of root.archive ? [[]] : dates) {
        if (!(await linked(root.path, parts))) {
          const folder = join(root.path, ...parts)
          folders.push(folder)
          trackedFolders.add(folder)
        }
      }
    }
    return folders
  }

  const unchanged = async (roots: readonly CodexRolloutRoot[], dates: readonly string[][]) => {
    for (const folder of await foldersOf(roots, dates)) {
      const entry = await statFolderUnlessAbsent(folder)
      // An unsettled stamp proves nothing: a later change in the same tick can share it.
      if (entry === undefined || (entry && stamps.state(folder, entry) !== 'current')) {
        return false
      }
    }
    return true
  }

  return {
    beforeWalk: async (root, dates) => {
      const stats = await Promise.all(
        (await foldersOf([root], dates)).map(async (folder) => ({
          folder,
          statAt: Date.now(),
          entry: await statFolderUnlessAbsent(folder)
        }))
      )
      return () => {
        for (const { folder, statAt, entry } of stats) {
          if (entry) {
            stamps.listed(folder, entry, statAt)
          }
        }
      }
    },
    settle: async (roots, dates) => {
      const folders = await foldersOf(roots, dates)
      let wait = 0
      for (const folder of folders) {
        if (left === 0 && !ownMutated.has(folder)) {
          continue
        }
        const entry = await statFolderUnlessAbsent(folder)
        if (entry && stamps.state(folder, entry) !== 'current') {
          wait = Math.max(wait, stamps.unsettledFor(entry))
        }
      }
      await delay(wait, undefined, { signal })
      return folders
    },
    unchanged,
    blocked: async (roots, dates, targetFolders) => {
      const folders = await foldersOf(roots, dates)
      if (targetFolders !== undefined) {
        if (ownUnlinksLeft === 0 && targetFolders.length > 0) {
          const tracked = new Set(folders)
          if (targetFolders.some((folder) => tracked.has(folder))) {
            ownRefused += 1
            return 'blocked'
          }
        }
        return 'ok'
      }
      if (left === 0) {
        for (const folder of folders) {
          if (ownMutated.has(folder)) {
            continue
          }
          const entry = await statFolderUnlessAbsent(folder)
          if (entry === undefined || (entry && stamps.state(folder, entry) !== 'current')) {
            refused += 1
            return 'blocked'
          }
        }
      }
      return ownUnlinksLeft === 0 ? 'checkTargetFolders' : 'ok'
    },
    relist: async (folder, list) => {
      const statAt = Date.now()
      const entry = await statFolderUnlessAbsent(folder)
      const own = ownMutated.has(folder)
      if (!entry) {
        ownMutated.delete(folder)
        return entry === null ? 'ok' : 'incomplete'
      }
      if (!own && stamps.state(folder, entry) === 'current') {
        return 'ok'
      }
      if (!own && left === 0) {
        refused += 1
        return 'relistCap'
      }
      const listed = await list(folder)
      if (!listed.ok) {
        return 'incomplete'
      }
      stamps.listed(folder, entry, statAt)
      if (own) {
        // Consume the own-unlink exemption on the first listing so repeated unsettled retries draw
        // from the external budget instead of bypassing both caps.
        ownMutated.delete(folder)
        if (listed.sawNewEntry && left > 0) {
          left -= 1
        }
      } else {
        left -= 1
      }
      return 'ok'
    },
    noteOwnUnlink: (folders) => {
      let touchedTracked = false
      for (const folder of folders) {
        if (trackedFolders.has(folder)) {
          ownMutated.add(folder)
          touchedTracked = true
        }
      }
      if (touchedTracked && ownUnlinksLeft > 0) {
        ownUnlinksLeft -= 1
      }
    },
    isTracked: (folder) => trackedFolders.has(folder),
    report: () => {
      if (refused > 0) {
        console.info(
          `[workspace-cleanup] Kept ${refused} Codex rollouts for the next sweep: ` +
            'folder re-list cap reached'
        )
        refused = 0
      }
      if (ownRefused > 0) {
        console.info(
          `[workspace-cleanup] Kept ${ownRefused} recent/archived Codex rollouts for the ` +
            'next sweep: recent-folder unlink cap reached'
        )
        ownRefused = 0
      }
    }
  }
}
