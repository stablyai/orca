// A runtime host's OS, from its own status entry: a paired server's, or a relayed WSL host's.
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { runtimeHostContactForEntry } from '../../../../../shared/remote-runtime/host-status/runtime-host-contact'
import { isWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import { translate } from '@/i18n/i18n'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { ExecutionHostPlatformFact } from './execution-host-platform-fact'
import { relayedWslHostPlatformFact } from './relayed-wsl-host-platform-fact'

// Why: resolved at call time so the reason follows the active UI language.
const runtimePlatformWithheld = (): string =>
  translate(
    'auto.lib.executionHostFacts.runtimePlatformWithheld',
    'The Quibo server has not reported its operating system yet. Reconnect to it and try again.'
  )
const runtimePlatformUpdate = (): string =>
  translate(
    'auto.lib.executionHostFacts.runtimePlatformUpdate',
    'This Quibo server does not report its operating system. Update the server to launch agents on it.'
  )

/** A paired server still being reached may yet report the facts a launch needs. */
export function runtimeContactPending(
  statuses: RuntimeStatuses,
  environmentId: string | null
): boolean {
  const entry = environmentId ? runtimeHostStatusEntry(statuses, environmentId) : undefined
  const contact = environmentId ? runtimeHostContactForEntry(entry) : null
  return (
    contact?.verdict === 'unverifiable' &&
    ['checking', 'transport-connecting'].includes(contact.reason)
  )
}

export function runtimeHostPlatformFact(
  statuses: RuntimeStatuses,
  environmentId: string,
  workspacePath: string | null | undefined
): ExecutionHostPlatformFact {
  const status = lastVerifiedRuntimeStatus(runtimeHostStatusEntry(statuses, environmentId))
  const relayed = relayedWslHostPlatformFact(environmentId, status, statuses)
  if (relayed) {
    return relayed
  }
  const hostPlatform = status?.hostPlatform
  if (!hostPlatform) {
    const reason = status ? runtimePlatformUpdate() : runtimePlatformWithheld()
    return {
      kind: 'withheld',
      reason,
      recovery: status ? 'updateServer' : 'reconnectServer',
      pending: runtimeContactPending(statuses, environmentId)
    }
  }
  // Why: a WSL UNC workspace on a Windows server runs its agents inside that distro.
  const platform =
    hostPlatform === 'win32' && workspacePath && isWslUncPath(workspacePath)
      ? 'linux'
      : hostPlatform
  return {
    kind: 'known',
    platform,
    hostKind: 'runtime',
    ...(status?.terminalWindowsShell ? { terminalWindowsShell: status.terminalWindowsShell } : {}),
    ...(status?.gitBashAvailable !== undefined ? { gitBashAvailable: status.gitBashAvailable } : {})
  }
}
