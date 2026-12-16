import { isProjectsHiddenHost } from '../../../../shared/project/catalog/hidden-projects'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorkspacePortScanResult } from '../../../../shared/workspace/ports/workspace-ports'
import {
  publishWorkspacePortScanForHost,
  scanWorkspacePortsForTarget,
  workspacePortScanKeyForTarget,
  type WorkspacePortScanPublisher
} from './workspace-port-actions'

/** Re-scans one host now. A failed scan keeps the host's last-good ports and records the failure. */
export async function refreshWorkspacePortScanForTarget(
  args: WorkspacePortScanPublisher & {
    runtimeTarget: RuntimeClientTarget
    mode?: 'manual' | 'visible'
  }
): Promise<void> {
  const host = getRuntimeTargetHostId(args.runtimeTarget)
  if (isProjectsHiddenHost(host)) {
    return
  }
  const scanKey = workspacePortScanKeyForTarget(args.runtimeTarget)
  const publish = (scan: WorkspacePortScanResult): void => {
    if (!isProjectsHiddenHost(host)) {
      publishWorkspacePortScanForHost({ ...args, scanKey, scan })
    }
  }
  try {
    publish(await scanWorkspacePortsForTarget(args.runtimeTarget, undefined, args.mode))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // Retain last-good ports on one failed refresh like background debounce, while recording host unavailability.
    const previous = args.getWorkspacePortScansByKey()[scanKey]
    publish({
      platform: previous?.platform ?? 'unknown',
      scannedAt: Date.now(),
      ports: previous?.ports ?? [],
      unavailableReason:
        message ||
        translate(
          'auto.components.right.sidebar.PortsPanel.740aca88ab',
          'Workspace port scan failed.'
        )
    })
  }
}
