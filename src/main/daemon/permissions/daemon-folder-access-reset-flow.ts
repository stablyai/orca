import { sameEndpointIdentity } from '../endpoint/identity/daemon-endpoint-incarnation'
import { getCurrentDaemonAdapter } from '../providers/lifecycle/daemon-provider-routing'
import { getDaemonProvider } from '../providers/lifecycle/daemon-provider-state'
import {
  isMacTccFolderClass,
  type DaemonPtyCwdClass,
  type MacTccFolderClass
} from '#shared/telemetry/daemon-adoption-telemetry'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { track } from '../../telemetry/client'
import {
  getDaemonFolderAccessMismatch,
  getDaemonFolderAccessTarget,
  refreshDaemonFolderAccessProbe,
  type DaemonFolderAccessMismatchNotice,
  type FreshDaemonAccess
} from './daemon-folder-access-mismatch'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'

export type DaemonFolderAccessResetResult =
  | { outcome: 'unsupported' }
  | { outcome: 'reset_failed' }
  | { outcome: 'probed'; mismatch: DaemonFolderAccessMismatchNotice | null }

export type MacFolderAccessPromptResult =
  | { status: 'unsupported' }
  | { status: 'reset_failed' }
  | { status: 'prompted'; prompted: boolean }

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

function readCurrentDaemonIdentity(): DaemonEndpointIdentity | null {
  const provider = getDaemonProvider()
  return provider ? getCurrentDaemonAdapter(provider).getDaemonIdentity() : null
}

export async function resetDaemonFolderAccess(
  identity: DaemonEndpointIdentity | null,
  prompt: (
    cwdClass: MacTccFolderClass,
    canonicalPath: string
  ) => Promise<MacFolderAccessPromptResult>
): Promise<DaemonFolderAccessResetResult> {
  if (process.platform !== 'darwin') {
    return { outcome: 'unsupported' }
  }
  const target = getDaemonFolderAccessTarget(identity)
  if (!target || !isMacTccFolderClass(target.cwdClass) || target.canonicalPath.length === 0) {
    return { outcome: 'unsupported' }
  }
  const step = await prompt(target.cwdClass, target.canonicalPath)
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
