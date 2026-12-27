// The one step that says a terminal's current launch is the one a launch-token hash names: the live
// runtime's own token, or, after a reattach left it none, the restored receipt and the hook server's
// commitment. Shared by the caller check and by the check that an asker is still the agent it proved.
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

/** The pane key the terminal's launch is proved for, or null. `claimedPaneKey` is the one the claimant names. */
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
    // Only an exact live-pane match may skip hook attestation after PTY, host and launch-secret checks.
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
