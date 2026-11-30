import { listGenerationHostDirectories } from './generation-host-directories'
import { readWaitingStage } from './generation-manifest-read'
import type { OrphanStages } from './generation-orphan-stages'
import type { StagedGeneration } from './generation-store'
import type { GenerationFileSystem } from './generation-store-file-system'

// The launch's one sweep: adopt each host's sole whole stage, delete other staging trees, and keep
// custody of any tree that could be neither read nor deleted.
export async function sweepStagingRoots(
  fs: GenerationFileSystem,
  stagingRoot: (hostKey: string) => string,
  orphans: OrphanStages,
  adopt: (waiting: StagedGeneration) => void
): Promise<void> {
  // Interrupted downloads may belong to a host this launch never opens, so visit every host's tmp tree.
  for (const host of await listGenerationHostDirectories(fs)) {
    // Unreadable (undefined) is not corrupt: leave that tree for a later launch rather than fail every
    // read, but never infer it empty: a new build for the host waits until it can be enumerated.
    const waiting = await readWaitingStage(fs, host.name, stagingRoot(host.name)).catch(
      () => undefined
    )
    if (waiting === undefined) {
      orphans.noteUnknownRoot(host.name, stagingRoot(host.name))
    }
    if (waiting === null) {
      // A root left behind could hold a stage a later launch adopts; remember its stages instead of failing the read.
      await fs
        .delete(stagingRoot(host.name))
        .catch(() => orphans.noteRoot(host.name, stagingRoot(host.name)))
    } else if (waiting !== undefined) {
      adopt(waiting)
    }
  }
}
