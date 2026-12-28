import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import {
  isMacTccFolderClass,
  type DaemonPtyCwdClass
} from '#shared/telemetry/daemon-adoption-telemetry'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { sameEndpointIdentity } from '../daemon/endpoint/identity/daemon-endpoint-incarnation'
import {
  getDaemonFolderAccessMismatch,
  getDaemonFolderAccessTarget,
  refreshDaemonFolderAccessProbe,
  type FreshDaemonAccess
} from '../daemon/permissions/daemon-folder-access-mismatch'
import type {
  DaemonFolderAccessResetResult,
  MacFolderAccessPromptResult
} from '../daemon/permissions/daemon-folder-access-reset'
import { getCurrentDaemonAdapter } from '../daemon/providers/lifecycle/daemon-provider-routing'
import { getDaemonProvider } from '../daemon/providers/lifecycle/daemon-provider-state'
import type { DaemonEndpointIdentity } from '../daemon/protocol/daemon-hello-protocol'
import { track } from '../telemetry/client'

const RESET_OUTCOME_ACTION = {
  allowed: 'reset_outcome_allowed',
  denied: 'reset_outcome_still_denied',
  unknown: 'reset_outcome_unknown'
} as const satisfies Record<FreshDaemonAccess, EventProps<'daemon_folder_access_notice'>['action']>

function emitResetOutcome(cwdClass: DaemonPtyCwdClass, access: FreshDaemonAccess): void {
  try {
    track('daemon_folder_access_notice', {
      action: RESET_OUTCOME_ACTION[access],
      cwd_class: cwdClass
    })
  } catch {
    // Telemetry failure must not change the reset outcome.
  }
}

function parsePromptResult(raw: unknown): MacFolderAccessPromptResult | null {
  if (typeof raw !== 'object' || raw === null || !('status' in raw)) {
    return null
  }
  if (raw.status === 'unsupported' || raw.status === 'reset_failed') {
    return { status: raw.status }
  }
  if (raw.status === 'prompted' && 'prompted' in raw && typeof raw.prompted === 'boolean') {
    return { status: 'prompted', prompted: raw.prompted }
  }
  return null
}

function readCurrentDaemonIdentity(): DaemonEndpointIdentity | null {
  const provider = getDaemonProvider()
  return provider ? getCurrentDaemonAdapter(provider).getDaemonIdentity() : null
}

/**
 * Coordinates macOS folder-access reset in backend mode: backend owns daemon mismatch evidence
 * and forced probes, while Electron main performs the Orca-attributed TCC reset and prompt.
 */
export function createBackendFolderAccessReset(
  callHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
): (identity: DaemonEndpointIdentity | null) => Promise<DaemonFolderAccessResetResult> {
  return async (identity) => {
    if (process.platform !== 'darwin') {
      return { outcome: 'unsupported' }
    }
    const target = getDaemonFolderAccessTarget(identity)
    if (!target || !isMacTccFolderClass(target.cwdClass) || target.canonicalPath.length === 0) {
      return { outcome: 'unsupported' }
    }
    // Never retry after a lost reply: a second reset would replay the OS prompt.
    let step: MacFolderAccessPromptResult | null
    try {
      step = parsePromptResult(
        await callHost({
          op: 'resetMacFolderAccess',
          cwdClass: target.cwdClass,
          canonicalPath: target.canonicalPath
        })
      )
    } catch {
      return { outcome: 'unsupported' }
    }
    if (!step) {
      return { outcome: 'unsupported' }
    }
    if (step.status !== 'prompted') {
      return { outcome: step.status }
    }
    // Recheck identity and target before probing so a replaced daemon is never misdiagnosed.
    const currentIdentity = readCurrentDaemonIdentity()
    const currentTarget = getDaemonFolderAccessTarget(currentIdentity)
    const sameContext =
      identity !== null &&
      currentIdentity !== null &&
      sameEndpointIdentity(identity, currentIdentity) &&
      currentTarget !== null &&
      currentTarget.canonicalPath === target.canonicalPath &&
      currentTarget.cwdClass === target.cwdClass
    if (!sameContext) {
      return { outcome: 'probed', mismatch: null }
    }
    if (step.prompted) {
      await refreshDaemonFolderAccessProbe(currentIdentity, { force: true })
    }
    const mismatch = getDaemonFolderAccessMismatch(currentIdentity)
    const access = step.prompted ? (mismatch?.freshDaemonAccess ?? 'unknown') : 'unknown'
    emitResetOutcome(target.cwdClass, access)
    return { outcome: 'probed', mismatch: mismatch && { ...mismatch, freshDaemonAccess: access } }
  }
}
