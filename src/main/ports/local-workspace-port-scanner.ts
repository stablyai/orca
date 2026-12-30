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
const MAX_CATALOG_ATTEMPTS = 3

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
    // An exhausted Stop budget isn't a command failure and must not pause background polling.
    if (options.deadline !== undefined && performance.now() >= options.deadline) {
      return makeUnavailableWorkspacePortScan('Port ownership verification timed out.')
    }
    if (isWorkspacePortScanCommandTimeout(error)) {
      recordWorkspacePortScanTimeout()
    }
    warnWorkspacePortScanFailure(error)
    return makeUnavailableWorkspacePortScan(`Port scanning is unavailable on ${process.platform}.`)
  }
}

export async function readPortListener(
  probes: readonly WorkspacePortProbe[],
  args: WorkspacePortKillRequest,
  deadline: number
): Promise<
  { listener: RawListeningPort; probe?: WorkspacePortProbe; matchedByCwd: boolean } | undefined
> {
  // Resolve aliases first so no catalog or filesystem awaits follow the live ownership check.
  const resolved = await resolveWorkspacePortProbes(probes, true)
  const index = new WorkspacePortPathIndex(resolved.probes)
  const scan = await observeWorkspaceListeners({ requireMetadata: true, deadline })
  if (!('metadataAvailable' in scan) || !scan.metadataAvailable) {
    return undefined
  }
  const listener = scan.ports.find((row) => row.pid === args.pid && row.port === args.port)
  if (!listener) {
    return undefined
  }
  const match = attributePortToNormalizedWorkspaces(listener, index)
  return { listener, probe: match?.probe, matchedByCwd: match?.confidence === 'cwd' }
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

    let probeCache = options.probeCache
    const { ports: rawPorts, metadataAvailable } = result
    let attributedPorts: ReturnType<typeof attributePortsToWorkspaces>
    let complete: boolean
    let scannedWorktreeIds: ReadonlySet<string> | undefined
    let normalizedWorktrees: readonly { worktree: WorkspacePortProbe; normalizedPath: string }[]
    if (probeCache && !options.requireMetadata) {
      // Limit retries on one OS scan. A stale catalog skips reconciliation below.
      let attempts = 0
      do {
        attempts += 1
        probeCache = probeCache.latest()
        const resolved = await resolveCachedWorkspacePortProbes(probeCache)
        complete = resolved.complete
        scannedWorktreeIds = resolved.worktreeIds
        normalizedWorktrees = probeCache.normalized
        attributedPorts = attributePortsToWorkspaces(
          rawPorts,
          normalizedWorktrees,
          resolved.getIndex
        )
        if (
          metadataAvailable &&
          complete &&
          rawPorts.length > 0 &&
          urlWatcher.getTrackedWorktreeIds &&
          probeCache.isCurrent()
        ) {
          const refreshed = await refreshMissingTrackedWorktreeAliases(
            probeCache,
            [...urlWatcher.getTrackedWorktreeIds()].filter(scan.isCurrent),
            attributedPorts,
            resolved.freshlyResolvedPaths
          )
          complete = refreshed.complete
          if (refreshed.aliasChanged) {
            attributedPorts = attributePortsToWorkspaces(
              rawPorts,
              normalizedWorktrees,
              resolved.getIndex
            )
          }
        }
      } while (!probeCache.isCurrent() && attempts < MAX_CATALOG_ATTEMPTS)
    } else {
      const resolved = await resolveWorkspacePortProbes(worktrees, options.requireMetadata)
      complete = resolved.complete
      normalizedWorktrees = resolved.probes
      attributedPorts = attributePortsToWorkspaces(rawPorts, normalizedWorktrees)
    }
    // The observation predates any new or replaced workspace in the refreshed catalog.
    const revalidated = probeCache !== options.probeCache
    if (revalidated && probeCache) {
      const unchanged = new Set<string>()
      for (const current of probeCache.probes) {
        const previous = options.probeCache?.getWorktree(current.id)
        if (
          previous?.path === current.path &&
          previous.hostId === current.hostId &&
          previous.instanceId === current.instanceId
        ) {
          unchanged.add(current.id)
        }
      }
      scannedWorktreeIds = unchanged
    }
    const wasObserved = (id: string): boolean =>
      !revalidated || scannedWorktreeIds?.has(id) === true
    const isCurrent = (id: string): boolean => scan.isCurrent(id) && wasObserved(id)
    const catalogCurrent = (): boolean => !probeCache || probeCache.isCurrent()
    // Only complete observations can prove listener loss. Partial scans may still validate live URLs.
    if (catalogCurrent() && metadataAvailable && !complete) {
      scan.apply(
        attributedPorts.flatMap(({ owner }) =>
          owner && isCurrent(owner.worktreeId) ? [owner.worktreeId] : []
        )
      )
    }
    if (catalogCurrent() && metadataAvailable && complete) {
      const fullScan =
        !revalidated && !options.requireMetadata && !options.repoId && !probeCache?.repoId
      scan.apply(fullScan ? 'all' : (scannedWorktreeIds ?? worktrees.map(({ id }) => id)))
      reconcileAdvertisedUrls(
        attributedPorts,
        normalizedWorktrees,
        urlWatcher,
        scannedWorktreeIds,
        fullScan,
        isCurrent
      )
    }
    const ports = attributedPorts
      .map((port) => {
        const id = port.owner?.worktreeId
        if (!id) {
          return enrichPort(port, undefined)
        }
        const removed = scan.wasRemoved(id)
        if (removed || !wasObserved(id)) {
          return enrichPort(
            { ...port, probe: undefined },
            removed ? undefined : urlWatcher,
            'stale'
          )
        }
        if (!scan.isCurrent(id) || !catalogCurrent()) {
          return enrichPort(port, urlWatcher, 'stale')
        }
        return enrichPort(port, urlWatcher, metadataAvailable ? 'live' : 'metadata-skipped')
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
