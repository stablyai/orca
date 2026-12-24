import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import '../../../../../../shared/remote-runtime/protocol/protocol-version'
import { TERMINAL_PAIRED_PARKING_RUNTIME_CAPABILITY } from '../../../../../../shared/terminal/runtime-policy/terminal-runtime-capabilities'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus
} from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'

export function canRestorePairedParkedTerminal(ptyId: string): boolean {
  const environmentId = getRemoteRuntimePtyEnvironmentId(ptyId)
  if (environmentId === null) {
    return false
  }
  // Retain last-verified capability across contact loss so reattach cannot cold-resume a duplicate (docs/agents-md-refs/ssh-execution-boundary.md).
  const entry = readRuntimeStatuses().get(environmentId)
  if (isRuntimeHostContactRevoked(entry)) {
    return false
  }
  const status = lastVerifiedRuntimeStatus(entry)
  return status?.capabilities?.includes(TERMINAL_PAIRED_PARKING_RUNTIME_CAPABILITY) === true
}

// Daemon worktreeId@@shortUuid IDs prevent cross-workspace reattach.
import '../../../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
