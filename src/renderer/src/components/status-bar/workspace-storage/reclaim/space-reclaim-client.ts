import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { SPACE_RECLAIM_RUNTIME_CAPABILITY } from '../../../../../../shared/remote-runtime/protocol/space-reclaim-runtime-capabilities'
import type {
  SpaceReclaimApplyResult,
  SpaceReclaimScanResult
} from '../../../../../../shared/workspace-disk-space/space-reclaim-types'
import { usageHostTarget } from '../../host-usage/host-usage-active-host'
import { translate } from '@/i18n/i18n'

// A first scan sizes every idle checkout with du; a large disk can take minutes.
const SCAN_TIMEOUT_MS = 10 * 60_000
const APPLY_TIMEOUT_MS = 5 * 60_000

export type SpaceReclaimHostScan =
  | { kind: 'ok'; result: SpaceReclaimScanResult }
  | { kind: 'needs-update' }
  | { kind: 'error'; message: string }

function isScanResult(value: unknown): value is SpaceReclaimScanResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    'scanId' in value &&
    typeof value.scanId === 'string' &&
    'candidates' in value &&
    Array.isArray(value.candidates)
  )
}

export async function scanSpaceReclaimOnHost(
  hostId: ExecutionHostId,
  idleDays: number
): Promise<SpaceReclaimHostScan> {
  const target = usageHostTarget(hostId)
  if (!target) {
    return {
      kind: 'error',
      message: translate('workspaceSpace.reclaim.noScan', 'This host has no Space scan.')
    }
  }
  try {
    if (
      target.kind === 'environment' &&
      !(await runtimeEnvironmentSupportsCapability(
        target.environmentId,
        SPACE_RECLAIM_RUNTIME_CAPABILITY
      ))
    ) {
      return { kind: 'needs-update' }
    }
    const result = await callRuntimeRpc<unknown>(
      target,
      'workspaceSpace.reclaimScan',
      { idleDays },
      { timeoutMs: SCAN_TIMEOUT_MS }
    )
    return isScanResult(result)
      ? { kind: 'ok', result }
      : {
          kind: 'error',
          message: translate(
            'workspaceSpace.reclaim.unreadable',
            'The host sent an unreadable answer.'
          )
        }
  } catch (error) {
    return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
  }
}

export async function applySpaceReclaimOnHost(
  hostId: ExecutionHostId,
  scanId: string,
  candidateId: string
): Promise<SpaceReclaimApplyResult> {
  const target = usageHostTarget(hostId)
  if (!target) {
    return {
      ok: false,
      reason: 'failed',
      message: translate('workspaceSpace.reclaim.noScan', 'This host has no Space scan.')
    }
  }
  try {
    return await callRuntimeRpc<SpaceReclaimApplyResult>(
      target,
      'workspaceSpace.reclaimApply',
      { scanId, candidateId },
      { timeoutMs: APPLY_TIMEOUT_MS }
    )
  } catch (error) {
    return {
      ok: false,
      reason: 'failed',
      message: error instanceof Error ? error.message : String(error)
    }
  }
}
