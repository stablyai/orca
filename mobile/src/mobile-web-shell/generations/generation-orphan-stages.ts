import { joinUri } from './generation-cache-uri'
import { MANIFEST_FILE_NAME } from './generation-asset-path'
import type { StagedGeneration } from './generation-store'
import type { GenerationFileSystem } from './generation-store-file-system'

// Retired stages whose delete failed: a later launch's sweep could adopt one over a newer build, so no
// new build commits for the host while one is still on disk. In memory, bounded by failed deletes in this
// process; persistent delete failure therefore keeps refusing newer builds for the host across restarts.
export type OrphanStages = {
  // Delete a stage whose role ended: one attempt, and a failure is remembered rather than retried.
  retire(hostKey: string, directory: string): Promise<boolean>
  note(hostKey: string, directory: string): void
  // Read-only: one existence check per remembered orphan, none when there are none.
  requireNone(staged: StagedGeneration): Promise<void>
  // A staging root that could not be deleted leaves each of its stages behind.
  noteRoot(hostKey: string, root: string): Promise<void>
  // The directory, or the host's whole tree, was deleted.
  forget(hostKey: string, directory?: string): void
}

export function createOrphanStages(fs: GenerationFileSystem): OrphanStages {
  const orphans = new Map<string, Set<string>>()
  const note = (hostKey: string, directory: string): void => {
    orphans.set(hostKey, (orphans.get(hostKey) ?? new Set<string>()).add(directory))
  }
  return {
    note,
    retire: async (hostKey, directory) => {
      try {
        await fs.delete(directory)
        return true
      } catch {
        note(hostKey, directory)
        return false
      }
    },
    requireNone: async (staged) => {
      const remaining = orphans.get(staged.hostKey)
      if (remaining === undefined) {
        return
      }
      for (const directory of Array.from(remaining)) {
        // The stage being committed moves out of tmp, so it cannot be adopted later.
        if (
          directory === staged.directory ||
          !(await fs.fileExists(joinUri(directory, MANIFEST_FILE_NAME)))
        ) {
          remaining.delete(directory)
        }
      }
      if (remaining.size === 0) {
        orphans.delete(staged.hostKey)
        return
      }
      throw new Error(
        `generation ${staged.buildId} waits for an earlier stage that could not be removed`
      )
    },
    noteRoot: async (hostKey, root) => {
      for (const entry of await fs.list(root).catch(() => [])) {
        if (entry.isDirectory) {
          note(hostKey, joinUri(root, entry.name))
        }
      }
    },
    forget: (hostKey, directory) => {
      if (directory === undefined) {
        orphans.delete(hostKey)
      } else {
        orphans.get(hostKey)?.delete(directory)
      }
    }
  }
}
