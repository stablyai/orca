import type {
  WorkspacePortKillRequest,
  WorkspacePortProbe,
  WorkspacePortScanResult
} from '../../shared/workspace/ports/workspace-ports'
import { advertisedUrlWatcher, type AdvertisedUrlWatcher } from './advertised-url-watcher'
import {
  attributePortToNormalizedWorkspaces,
  attributePortsToWorkspaces,
  compareWorkspacePorts,
  enrichPort,
  refreshMissingTrackedWorktreeAliases,
  resolveCachedWorkspacePortProbes,
  resolveWorkspacePortProbes,
  reconcileAdvertisedUrls
} from './local-workspace-port-attribution'
import { WorkspacePortPathIndex } from './workspace-port-path-index'
import { scanPlatformListeningPorts } from './local-workspace-platform-port-scanner'
import {
  getWorkspacePortScanCooldown,
  isWorkspacePortScanCommandTimeout,
  makeUnavailableWorkspacePortScan,
  recordWorkspacePortScanSuccess,
  recordWorkspacePortScanTimeout,
  warnWorkspacePortScanFailure,
  type PlatformListeningPortScan,
  type RawListeningPort,
  type WorkspacePortScanOptions
} from './local-workspace-port-scan-state'

const MAX_PORTS = 200

export type WorkspacePortProbeSource =
  | readonly WorkspacePortProbe[]
  | (() => readonly WorkspacePortProbe[] | Promise<readonly WorkspacePortProbe[]>)

type ScanUrlWatcher = Pick<AdvertisedUrlWatcher, 'lookup' | 'reconcileWorkspaces' | 'localScans'> &
  Partial<Pick<AdvertisedUrlWatcher, 'getTrackedWorktreeIds' | 'hasLocalScanEvidence'>>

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

async function observeWorkspaceListeners(
  options: WorkspacePortScanOptions
): Promise<PlatformListeningPortScan | WorkspacePortScanResult> {
  const cooldown = getWorkspacePortScanCooldown()
  if (cooldown.isCoolingDown) {
    return makeUnavailableWorkspacePortScan(
      `Port scanning is temporarily paused after a command timeout. Retrying in ${Math.ceil(
        cooldown.remainingMs / 1000
      )}s.`
    )
  }

  try {
    const result = await scanPlatformListeningPorts(options)
    recordWorkspacePortScanSuccess()
    return result
  } catch (error) {
    if (isWorkspacePortScanCommandTimeout(error)) {
      recordWorkspacePortScanTimeout()
    }
    warnWorkspacePortScanFailure(error)
    return makeUnavailableWorkspacePortScan(`Port scanning is unavailable on ${process.platform}.`)
  }
}

export async function readPortListener(
  probes: readonly WorkspacePortProbe[],
  args: WorkspacePortKillRequest
): Promise<{ listener: RawListeningPort; probe?: WorkspacePortProbe } | undefined> {
  // Resolve aliases first so no catalog or filesystem awaits follow the live ownership check.
  const resolved = await resolveWorkspacePortProbes(probes, true)
  const index = new WorkspacePortPathIndex(resolved.probes)
  const scan = await observeWorkspaceListeners({ requireMetadata: true })
  if (!('metadataAvailable' in scan) || !scan.metadataAvailable) {
    return undefined
  }
  const listener = scan.ports.find((row) => row.pid === args.pid && row.port === args.port)
  if (!listener) {
    return undefined
  }
  const owner = attributePortToNormalizedWorkspaces(listener, index)
  const probe =
    owner &&
    probes.find(
      (row) => row.id === owner.worktreeId && row.repoId === owner.repoId && row.path === owner.path
    )
  return { listener, probe }
}

export async function scanWorkspacePorts(
  source: WorkspacePortProbeSource,
  urlWatcher: ScanUrlWatcher = advertisedUrlWatcher,
  options: WorkspacePortScanOptions = {}
): Promise<WorkspacePortScanResult> {
  let scan = urlWatcher.localScans.begin()
  try {
    let worktrees = typeof source === 'function' ? await source() : source
    // Re-read an async catalog if a workspace it returned was removed during discovery.
    while (typeof source === 'function' && worktrees.some(({ id }) => scan.wasRemoved(id))) {
      scan.release()
      scan = urlWatcher.localScans.begin()
      worktrees = await source()
    }

    const skipped = skippedWorkspacePortScan(worktrees, options, urlWatcher)
    if (skipped) {
      return skipped
    }

    const result = await observeWorkspaceListeners(options)
    if (!('metadataAvailable' in result)) {
      return result
    }

    const catalogCurrent = (): boolean => !options.probeCache || options.probeCache.isCurrent()
    const { ports: rawPorts, metadataAvailable } = result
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
        catalogCurrent()
      ) {
        const refreshed = await refreshMissingTrackedWorktreeAliases(
          options.probeCache,
          [...urlWatcher.getTrackedWorktreeIds()].filter(scan.isCurrent),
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
    // Only complete observations can prove listener loss. Partial scans may still validate live URLs.
    if (catalogCurrent() && metadataAvailable && !complete) {
      scan.apply(attributedPorts.flatMap(({ owner }) => (owner ? [owner.worktreeId] : [])))
    }
    if (catalogCurrent() && metadataAvailable && complete) {
      const fullScan = !options.requireMetadata && !options.repoId && !options.probeCache?.repoId
      scan.apply(fullScan ? 'all' : (scannedWorktreeIds ?? worktrees.map(({ id }) => id)))
      reconcileAdvertisedUrls(
        attributedPorts,
        normalizedWorktrees,
        urlWatcher,
        scannedWorktreeIds,
        fullScan,
        scan.isCurrent
      )
    }
    const ports = attributedPorts
      .map((port) => {
        const id = port.owner?.worktreeId
        if (!id || scan.wasRemoved(id)) {
          return enrichPort(port, undefined)
        }
        return enrichPort(
          port,
          urlWatcher,
          !scan.isCurrent(id) || !metadataAvailable || !catalogCurrent()
        )
      })
      .sort(compareWorkspacePorts)
      .slice(0, MAX_PORTS)
    return { platform: process.platform, scannedAt: Date.now(), ports }
  } catch (error) {
    warnWorkspacePortScanFailure(error)
    return makeUnavailableWorkspacePortScan(`Port scanning is unavailable on ${process.platform}.`)
  } finally {
    scan.release()
  }
}
