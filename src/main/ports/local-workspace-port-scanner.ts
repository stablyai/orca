import type {
  WorkspacePortProbe,
  WorkspacePortScanResult
} from '../../shared/workspace/ports/workspace-ports'
import { advertisedUrlWatcher, type AdvertisedUrlWatcher } from './advertised-url-watcher'
import {
  attributePortsToWorkspaces,
  compareWorkspacePorts,
  enrichPort,
  refreshMissingTrackedWorktreeAliases,
  resolveCachedWorkspacePortProbes,
  resolveWorkspacePortProbes,
  reconcileAdvertisedUrls
} from './local-workspace-port-attribution'
import { scanPlatformListeningPorts } from './local-workspace-platform-port-scanner'
import {
  getWorkspacePortScanCooldown,
  isWorkspacePortScanCommandTimeout,
  makeUnavailableWorkspacePortScan,
  recordWorkspacePortScanSuccess,
  recordWorkspacePortScanTimeout,
  warnWorkspacePortScanFailure,
  type WorkspacePortScanOptions
} from './local-workspace-port-scan-state'

const MAX_PORTS = 200
let nextScanSequence = 0
const lastAppliedScan = new WeakMap<ScanUrlWatcher, number>()

export type WorkspacePortProbeSource =
  | readonly WorkspacePortProbe[]
  | (() => readonly WorkspacePortProbe[] | Promise<readonly WorkspacePortProbe[]>)

type ScanUrlWatcher = Pick<AdvertisedUrlWatcher, 'lookup' | 'reconcileWorkspaces'> &
  Partial<
    Pick<
      AdvertisedUrlWatcher,
      'getTrackedWorktreeIds' | 'hasLocalScanEvidence' | 'worktreeRemovalGeneration'
    >
  >

export function skippedWorkspacePortScan(
  worktrees: readonly WorkspacePortProbe[],
  options: WorkspacePortScanOptions,
  urlWatcher: ScanUrlWatcher = advertisedUrlWatcher
): WorkspacePortScanResult | undefined {
  if (
    options.background === true &&
    !options.requireMetadata &&
    worktrees.length === 0 &&
    !options.probeCache?.probes.length &&
    !urlWatcher.hasLocalScanEvidence?.()
  ) {
    return { platform: process.platform, scannedAt: Date.now(), ports: [], skipped: true }
  }
  return undefined
}

export async function scanWorkspacePorts(
  source: WorkspacePortProbeSource,
  urlWatcher: ScanUrlWatcher = advertisedUrlWatcher,
  options: WorkspacePortScanOptions = {}
): Promise<WorkspacePortScanResult> {
  const sequence = ++nextScanSequence
  let removalGeneration: number | undefined
  let worktrees: readonly WorkspacePortProbe[]
  // A removal can invalidate the runtime catalog before the listener scan starts.
  do {
    removalGeneration = urlWatcher.worktreeRemovalGeneration
    worktrees = typeof source === 'function' ? await source() : source
  } while (removalGeneration !== urlWatcher.worktreeRemovalGeneration)

  const skipped = skippedWorkspacePortScan(worktrees, options, urlWatcher)
  if (skipped) {
    return skipped
  }

  const cooldown = getWorkspacePortScanCooldown()
  if (cooldown.isCoolingDown) {
    return makeUnavailableWorkspacePortScan(
      `Port scanning is temporarily paused after a command timeout. Retrying in ${Math.ceil(
        cooldown.remainingMs / 1000
      )}s.`
    )
  }

  const isCurrent = (): boolean =>
    sequence >= (lastAppliedScan.get(urlWatcher) ?? 0) &&
    removalGeneration === urlWatcher.worktreeRemovalGeneration &&
    (!options.probeCache || options.probeCache.isCurrent())
  try {
    const { ports: rawPorts, metadataAvailable } = await scanPlatformListeningPorts(options)
    recordWorkspacePortScanSuccess()
    let attributedPorts: ReturnType<typeof attributePortsToWorkspaces>
    let complete: boolean
    let scannedWorktreeIds: ReadonlySet<string> | undefined
    let normalizedWorktrees: readonly { worktree: WorkspacePortProbe; normalizedPath: string }[]
    if (options.probeCache && !options.requireMetadata) {
      const resolved = await resolveCachedWorkspacePortProbes(options.probeCache)
      complete = resolved.complete
      scannedWorktreeIds = resolved.worktreeIds
      normalizedWorktrees = options.probeCache.normalized
      attributedPorts = attributePortsToWorkspaces(rawPorts, normalizedWorktrees, resolved.getIndex)
      if (
        metadataAvailable &&
        complete &&
        rawPorts.length > 0 &&
        urlWatcher.getTrackedWorktreeIds &&
        isCurrent()
      ) {
        const refreshed = await refreshMissingTrackedWorktreeAliases(
          options.probeCache,
          urlWatcher.getTrackedWorktreeIds(),
          attributedPorts,
          resolved.freshlyResolvedPaths
        )
        if (!refreshed.complete) {
          complete = false
        }
        if (refreshed.aliasChanged) {
          attributedPorts = attributePortsToWorkspaces(
            rawPorts,
            normalizedWorktrees,
            resolved.getIndex
          )
        }
      }
    } else {
      const resolved = await resolveWorkspacePortProbes(worktrees, options.requireMetadata)
      complete = resolved.complete
      normalizedWorktrees = resolved.probes
      attributedPorts = attributePortsToWorkspaces(rawPorts, normalizedWorktrees)
    }
    // Both reconciliation and lookup can evict a banner validated by a newer scan.
    if (isCurrent()) {
      lastAppliedScan.set(urlWatcher, sequence)
      // Missing metadata cannot prove listener loss; only PTY output can restore an evicted URL (#11161).
      if (metadataAvailable && complete) {
        const fullScan = !options.requireMetadata && !options.repoId && !options.probeCache?.repoId
        reconcileAdvertisedUrls(
          attributedPorts,
          normalizedWorktrees,
          urlWatcher,
          scannedWorktreeIds,
          fullScan
        )
      }
    }
    const ports = attributedPorts
      .map((port) => enrichPort(port, isCurrent() ? urlWatcher : undefined))
      .sort(compareWorkspacePorts)
      .slice(0, MAX_PORTS)
    return { platform: process.platform, scannedAt: Date.now(), ports }
  } catch (error) {
    if (isWorkspacePortScanCommandTimeout(error)) {
      recordWorkspacePortScanTimeout()
    }
    warnWorkspacePortScanFailure(error)
    return makeUnavailableWorkspacePortScan(`Port scanning is unavailable on ${process.platform}.`)
  }
}
