import type {
  OrchestrationCompatibilityTerminalAuthority,
  RestoredOrchestrationAuthorityReceipt
} from './orchestration-compatibility-authority'

export type TerminalLaunchProofReaders = {
  restoredReceipt: (ptyId: string) => RestoredOrchestrationAuthorityReceipt | undefined
  hostScopesEqual: (
    left: OrchestrationCompatibilityTerminalAuthority['hostScope'],
    right: OrchestrationCompatibilityTerminalAuthority['hostScope']
  ) => boolean
  attest: (candidate: {
    paneKey: string
    launchTokenHash: string
    connectionId: string | null
    terminalProvenance: 'current_runtime' | 'restored'
  }) => { paneKey: string } | null
}

export function proveTerminalLaunch(
  read: TerminalLaunchProofReaders,
  terminal: OrchestrationCompatibilityTerminalAuthority,
  launchTokenHash: string,
  claimedPaneKey: string,
  options?: { currentRuntimeLaunchSufficient?: boolean }
): string | null {
  if (!terminal.paneKey) {
    return null
  }
  let terminalProvenance: 'current_runtime' | 'restored'
  if (terminal.launchTokenHash) {
    if (launchTokenHash !== terminal.launchTokenHash) {
      return null
    }
    terminalProvenance = 'current_runtime'
  } else {
    const receipt = read.restoredReceipt(terminal.ptyId)
    if (
      !receipt ||
      receipt.ptyId !== terminal.ptyId ||
      receipt.worktreeId !== terminal.worktreeId ||
      receipt.terminalHandle !== terminal.terminalHandle ||
      receipt.paneKey !== terminal.paneKey ||
      receipt.processIncarnation !== terminal.processIncarnation ||
      !read.hostScopesEqual(receipt.hostScope, terminal.hostScope)
    ) {
      return null
    }
    terminalProvenance = 'restored'
  }
  if (
    options?.currentRuntimeLaunchSufficient &&
    terminalProvenance === 'current_runtime' &&
    claimedPaneKey === terminal.paneKey
  ) {
    return claimedPaneKey
  }
  const attestation = read.attest({
    paneKey: claimedPaneKey,
    launchTokenHash,
    connectionId: terminal.hostScope.kind === 'ssh' ? terminal.hostScope.targetId : null,
    terminalProvenance
  })
  return attestation && attestation.paneKey === terminal.paneKey ? attestation.paneKey : null
}
