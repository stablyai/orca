import type { OrcadMigrationManifest } from '#shared/orcad-migration/orcad-migration-manifest'
import type { StoreRuntimeState } from '../../../loading-store/store-runtime-state'
import {
  readTerminalScrollbackStoredBytesSync,
  writeTerminalScrollbackSnapshotSync
} from '../../../../pty/scrollback/terminal-scrollback-snapshots'
import { deleteUnreferencedOrcadMigrationScrollback } from './orcad-source-scrollback-cleanup'
import {
  findSnapshotBytes,
  matchesOrcadMigrationSnapshotBytes
} from './orcad-source-scrollback-state'

type RetentionRuntime = Pick<
  StoreRuntimeState,
  'state' | 'terminalScrollbackSnapshotStorage' | 'migrationScrollback'
>

/** Persist signed snapshots until commit/abandonment so tab closes cannot break transfer retries. */
export function syncOrcadMigrationScrollbackRetention(
  runtime: RetentionRuntime,
  pending: readonly OrcadMigrationManifest[],
  releaseFinished: boolean
): void {
  const { migrationScrollback } = runtime
  for (const manifest of pending) {
    if (migrationScrollback.isRetaining(manifest.migrationId)) {
      continue
    }
    const snapshots = manifest.payload.dormantState?.terminalScrollbackSnapshots ?? []
    for (const descriptor of snapshots) {
      persistInlineSnapshot(runtime, descriptor)
    }
    migrationScrollback.retain(
      manifest.migrationId,
      snapshots.map((snapshot) => snapshot.ref)
    )
  }
  if (!releaseFinished) {
    return
  }
  const released = migrationScrollback.releaseFinished(
    new Set(pending.map((manifest) => manifest.migrationId))
  )
  deleteUnreferencedOrcadMigrationScrollback(runtime, released)
}

function persistInlineSnapshot(
  runtime: RetentionRuntime,
  descriptor: NonNullable<
    NonNullable<OrcadMigrationManifest['payload']['dormantState']>['terminalScrollbackSnapshots']
  >[number]
): void {
  const storage = runtime.terminalScrollbackSnapshotStorage
  // A newer inline copy (local-only park) can supersede a file under the same ref; keep what was signed.
  const stored = readTerminalScrollbackStoredBytesSync(descriptor.ref, storage)
  if (matchesOrcadMigrationSnapshotBytes(stored, descriptor)) {
    return
  }
  const bytes = findSnapshotBytes(runtime.state, descriptor, storage)
  if (bytes) {
    writeTerminalScrollbackSnapshotSync({
      tabId: descriptor.tabId,
      leafId: descriptor.leafId,
      buffer: bytes.toString('utf8'),
      storage
    })
  }
}
