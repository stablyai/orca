import { joinUri } from './generation-cache-uri'
import { MANIFEST_FILE_NAME } from './generation-asset-path'
import type { CommitIncident, DeferredCommits, UnreadCommit } from './generation-deferred-commits'
import type { GenerationHostOrder } from './generation-host-order'
import type { OrphanStages } from './generation-orphan-stages'
import { parseGenerationManifest } from './generation-manifest-read'
import type { ActiveGeneration, StagedGeneration } from './generation-store'
import type { GenerationFileSystem } from './generation-store-file-system'
import type { MobileWebShellSavedVersion } from '../update-recovery/mobile-web-shell-update-failure'
import { recordUpdateFailureIn } from './mobile-web-shell-update-failure-log'

// Unknown is not absent: an unreadable tree may still hold a verified build.
export type ActiveRead =
  | { readonly kind: 'active'; readonly generation: ActiveGeneration }
  | { readonly kind: 'absent' }
  | { readonly kind: 'unresolved' }

// A failed deferred commit, with the saved build this read itself proved (null only when proven absent).
export type DeliveredCommitIncident = {
  readonly id: number
  readonly failedBuildId: string
  readonly cachedBuildId: string | null
}

// Unresolved means the active tree could not be read; it never delivers or clears an incident.
export type ShellGenerationRead =
  | {
      readonly resolution: 'resolved'
      readonly active: ActiveGeneration | null
      readonly incident: DeliveredCommitIncident | null
    }
  | { readonly resolution: 'unresolved' }

// The store's one active read. Rejects when the listing fails, which is unresolved too.
export async function resolveActiveGeneration(
  fs: GenerationFileSystem,
  generations: string,
  discard: (() => Promise<void>) | null
): Promise<ActiveRead> {
  const directories = (await fs.list(generations)).filter((entry) => entry.isDirectory)
  if (directories.length === 0) {
    return { kind: 'absent' }
  }
  // Multiple generations or a mismatched manifest leave no trustworthy activation; discard the host cache and redownload.
  const only = directories.length === 1 ? directories[0] : null
  if (only !== null) {
    const directory = joinUri(generations, only.name)
    // Ignore legacy manifest-next.json; it cannot prove activation.
    let text: string | null
    try {
      text = await fs.readText(joinUri(directory, MANIFEST_FILE_NAME))
    } catch {
      // Unreadable is not corrupt: preserve verified cache through transient I/O and let the caller redownload.
      return { kind: 'unresolved' }
    }
    const manifest = text === null ? null : parseGenerationManifest(text)
    if (manifest !== null && manifest.buildId === only.name) {
      return { kind: 'active', generation: { buildId: manifest.buildId, directory, manifest } }
    }
  }
  await discard?.()
  return { kind: 'absent' }
}

// Derived from this read only; the store never passes on what an earlier read saw.
export function deliveredShellRead(
  active: ActiveGeneration | null,
  held: CommitIncident | null
): ShellGenerationRead {
  return {
    resolution: 'resolved',
    active,
    incident:
      held === null
        ? null
        : { id: held.id, failedBuildId: held.failedBuildId, cachedBuildId: active?.buildId ?? null }
  }
}

// The one record of an actual commit failure, written from the read that followed it. Best effort and
// inside the running store operation: queuing the write behind itself would deadlock.
export async function recordCommitFailure(
  fs: GenerationFileSystem,
  hostId: string,
  outcome: UnreadCommit,
  read: ActiveRead
): Promise<string | null> {
  if (outcome === null || !('failed' in outcome)) {
    return null
  }
  const savedVersion: MobileWebShellSavedVersion =
    read.kind === 'active' ? 'kept' : read.kind === 'absent' ? 'none' : 'unknown'
  await recordUpdateFailureIn(fs, {
    hostId,
    at: Date.now(),
    reason: 'cache-write-failed',
    hostCode: null,
    offeredBuildId: outcome.failed,
    cachedBuildId: read.kind === 'active' ? read.generation.buildId : null,
    outcome: 'commit-failed',
    wall: null,
    savedVersion
  }).catch(() => undefined)
  return outcome.failed
}

type OpenActiveDeps = {
  fs: GenerationFileSystem
  deferred: DeferredCommits
  activeMemo: Map<string, ActiveGeneration>
  hostOrder: GenerationHostOrder
  orphans: OrphanStages
  commit: (staged: StagedGeneration) => Promise<ActiveGeneration>
  resolveActive: (hostKey: string) => Promise<ActiveRead>
}

// One active read per call. A stage that cannot commit keeps the active build; the failure is recorded
// here, once, from what that same read proved about the saved build, and held as the host's incident.
export async function openActiveGeneration(
  deps: OpenActiveDeps,
  hostKey: string,
  hostId: string
): Promise<ShellGenerationRead> {
  const { deferred, activeMemo, orphans } = deps
  const outcome = await deferred.commitUnread(hostKey, deps.commit, (stage) =>
    orphans.retire(stage.hostKey, stage.directory)
  )
  const noteFailure = async (read: ActiveRead): Promise<void> => {
    const failed = await recordCommitFailure(deps.fs, hostId, outcome, read)
    if (failed !== null) {
      deferred.noteIncident(hostKey, failed)
    }
  }
  const memo = activeMemo.get(hostKey)
  let read: ActiveRead
  try {
    read =
      memo === undefined ? await deps.resolveActive(hostKey) : { kind: 'active', generation: memo }
  } catch (error) {
    await noteFailure({ kind: 'unresolved' })
    throw error
  }
  await noteFailure(read)
  if (read.kind === 'unresolved') {
    return { resolution: 'unresolved' }
  }
  const active = read.kind === 'active' ? read.generation : null
  // Opening counts as use even if the host’s bundle was downloaded long ago.
  if (active !== null) {
    activeMemo.set(hostKey, active)
    await deps.hostOrder.touch(hostKey)
  }
  return deliveredShellRead(active, deferred.incident(hostKey))
}
