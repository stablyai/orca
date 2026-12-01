import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { setTimeout as delay } from 'node:timers/promises'
import { createCodexRolloutFolderStamps } from './codex-rollout-folder-stamps'
import { createNestedWslLinkProbe, statFolderUnlessAbsent } from './codex-rollout-path-probes'

const RELISTS_PER_SWEEP = 25

/** A real sessions or archived_sessions folder. */
export type CodexRolloutRoot = { path: string; archive: boolean }

export type RelistListingResult = { ok: boolean; sawNewEntry: boolean }
export type RelistOutcome = 'ok' | 'relistCap' | 'incomplete'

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
  unchanged(
    roots: readonly CodexRolloutRoot[],
    dates: readonly string[][],
    listedThisPass?: ReadonlyMap<string, bigint>
  ): Promise<boolean>
  /** Whether a refresh now would be refused: the cap is spent and a folder needs listing again. */
  blocked(roots: readonly CodexRolloutRoot[], dates: readonly string[][]): Promise<boolean>
  /** Lists a folder again when it changed; own unlinks only spend the cap if new entries appear. */
  relist(
    folder: string,
    list: (folder: string) => Promise<RelistListingResult>,
    listedThisPass: Map<string, bigint>
  ): Promise<RelistOutcome>
  /** Marks a folder mutated by our own unlink so re-verifying it does not spend external budget. */
  noteOwnUnlink(folder: string): void
  report(): void
}

/**
 * Re-listing a folder is O(entries): a sweep re-lists at most RELISTS_PER_SWEEP externally changed
 * folders, and later candidates wait for the next sweep.
 */
export function createCodexRolloutFolderRelists(signal?: AbortSignal): CodexRolloutFolderRelists {
  const stamps = createCodexRolloutFolderStamps()
  const ownMutated = new Set<string>()
  let left = RELISTS_PER_SWEEP
  let refused = 0

  /** Today's dated folders and the archive, skipping any below a link into WSL. */
  const foldersOf = async (roots: readonly CodexRolloutRoot[], dates: readonly string[][]) => {
    const linked = createNestedWslLinkProbe()
    const folders: string[] = []
    for (const root of roots) {
      for (const parts of root.archive ? [[]] : dates) {
        if (!(await linked(root.path, parts))) {
          folders.push(join(root.path, ...parts))
        }
      }
    }
    return folders
  }

  const unchanged = async (
    roots: readonly CodexRolloutRoot[],
    dates: readonly string[][],
    listedThisPass?: ReadonlyMap<string, bigint>
  ) => {
    for (const folder of await foldersOf(roots, dates)) {
      const entry = await statFolderUnlessAbsent(folder)
      if (entry === undefined) {
        return false
      }
      if (!entry || stamps.state(folder, entry) === 'current') {
        continue
      }
      if (listedThisPass?.get(folder) === entry.mtimeNs && stamps.hasIdentity(folder, entry)) {
        continue
      }
      return false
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
      for (const folder of left > 0 ? folders : []) {
        if (ownMutated.has(folder)) {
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
    blocked: async (roots, dates) => {
      if (left > 0) {
        return false
      }
      for (const folder of await foldersOf(roots, dates)) {
        if (ownMutated.has(folder)) {
          continue
        }
        const entry = await statFolderUnlessAbsent(folder)
        if (entry === undefined || (entry && stamps.state(folder, entry) !== 'current')) {
          refused += 1
          return true
        }
      }
      return false
    },
    relist: async (folder, list, listedThisPass) => {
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
      listedThisPass.set(folder, entry.mtimeNs)
      if (own) {
        if (stamps.state(folder, entry) === 'current') {
          ownMutated.delete(folder)
        }
        if (listed.sawNewEntry) {
          if (left === 0) {
            refused += 1
            return 'relistCap'
          }
          left -= 1
        }
      } else {
        left -= 1
      }
      return 'ok'
    },
    noteOwnUnlink: (folder) => {
      ownMutated.add(folder)
    },
    report: () => {
      if (refused > 0) {
        console.info(
          `[workspace-cleanup] Kept ${refused} Codex rollouts for the next sweep: folder re-list cap reached`
        )
        refused = 0
      }
    }
  }
}
