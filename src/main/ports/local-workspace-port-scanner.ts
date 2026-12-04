import type {
  WorkspacePortProbe,
  WorkspacePortScanResult
} from '../../shared/workspace/ports/workspace-ports'
import { advertisedUrlWatcher, type AdvertisedUrlWatcher } from './advertised-url-watcher'
import {
  compareWorkspacePorts,
  enrichPort,
  normalizeWorkspacePortProbes,
  reconcileAdvertisedUrls
} from './local-workspace-port-attribution'
import {
  getWorkspacePortScanCooldown,
  isWorkspacePortScanCommandTimeout,
  makeUnavailableWorkspacePortScan,
  recordWorkspacePortScanSuccess,
  recordWorkspacePortScanTimeout,
  warnWorkspacePortScanFailure,
  type WorkspacePortScanOptions
} from './local-workspace-port-scan-state'
import { runWorkspacePortScan } from './port-scan-command-client'

const MAX_PORTS = 200

type PortScanUrlWatcher = Pick<AdvertisedUrlWatcher, 'lookup' | 'reconcileWorkspaces'> &
  Partial<Pick<AdvertisedUrlWatcher, 'reconcileAttributedPorts'>>

export async function scanWorkspacePorts(
  worktrees: WorkspacePortProbe[],
  urlWatcher: PortScanUrlWatcher = advertisedUrlWatcher,
  options: WorkspacePortScanOptions = {}
): Promise<WorkspacePortScanResult> {
  const cooldown = getWorkspacePortScanCooldown()
  if (cooldown.isCoolingDown) {
    return makeUnavailableWorkspacePortScan(
      `Port scanning is temporarily paused after a command timeout. Retrying in ${Math.ceil(
        cooldown.remainingMs / 1000
      )}s.`
    )
  }

  try {
    const {
      platform,
      scannedAt,
      canReconcile,
      ports: attributedPorts
    } = await runWorkspacePortScan(worktrees, options)
    recordWorkspacePortScanSuccess()
    // Missing metadata cannot prove listener loss; eviction would discard URLs only PTY output can restore (#11161).
    if (canReconcile) {
      if (urlWatcher.reconcileAttributedPorts) {
        urlWatcher.reconcileAttributedPorts(worktrees, attributedPorts)
      } else {
        reconcileAdvertisedUrls(
          attributedPorts,
          normalizeWorkspacePortProbes(worktrees),
          urlWatcher
        )
      }
    }
    const ports = attributedPorts
      .map((port) => enrichPort(port, urlWatcher))
      .sort(compareWorkspacePorts)
      .slice(0, MAX_PORTS)
    return { platform, scannedAt, ports }
  } catch (error) {
    if (isWorkspacePortScanCommandTimeout(error)) {
      recordWorkspacePortScanTimeout()
    }
    warnWorkspacePortScanFailure(error)
    return makeUnavailableWorkspacePortScan(`Port scanning is unavailable on ${process.platform}.`)
  }
}
