import { joinUri } from './generation-cache-uri'
import { MANIFEST_FILE_NAME } from './generation-asset-path'
import type { DeferredCommits } from './generation-deferred-commits'
import type { OrphanStages } from './generation-orphan-stages'
import type { StagedGeneration } from './generation-store'
import type { GenerationFileSystem } from './generation-store-file-system'

// The queued half of deferCommit, run on the store queue. `current` is read when this runs and again
// after the one existence read, with nothing awaited between that last read and the waiting mutation.
// An abandoned or vanished stage retires only itself (one delete, or remembered if that fails) and the
// stage already waiting is untouched; an existence read that rejects for a current caller rethrows.
export async function deferIncomingStage(args: {
  fs: GenerationFileSystem
  deferred: DeferredCommits
  orphans: OrphanStages
  incoming: StagedGeneration
  current: () => boolean
}): Promise<boolean> {
  const { fs, deferred, orphans, incoming, current } = args
  const retireIncoming = () => orphans.retire(incoming.hostKey, incoming.directory)
  // A host-cache delete queued ahead may already have removed it; adopting it would later read as a
  // failed commit.
  let present = false
  if (current()) {
    try {
      present = await fs.fileExists(joinUri(incoming.directory, MANIFEST_FILE_NAME))
    } catch (error) {
      await retireIncoming()
      if (current()) {
        throw error
      }
      return false
    }
  }
  if (!present || !current()) {
    await retireIncoming()
    return false
  }
  const replaced = deferred.defer(incoming)
  if (replaced !== null) {
    await orphans.retire(replaced.hostKey, replaced.directory)
  }
  return true
}
