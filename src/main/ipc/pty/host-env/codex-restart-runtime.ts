import { readCodexPaneSelectionKey } from '../../../codex/configuration/homes/codex-pane-account-registry'
import { PTY_CONTROLLER_LIST_TIMEOUT_MS } from '../../../runtime/terminal/lifecycle/pty-controller-inventory-budget'
import { getProviderForPty } from '../provider/registry'

export async function isCodexRestartPtyProvenWsl(ptyId: string): Promise<boolean> {
  const recordedLane = await readCodexPaneSelectionKey(ptyId)
  if (recordedLane !== undefined) {
    return recordedLane.startsWith('wsl:')
  }
  // Pinned resumes and older panes can lack an account record. Use the original provider's launch facts.
  try {
    const sessions = await getProviderForPty(ptyId).listProcesses({
      deadlineMs: Date.now() + PTY_CONTROLLER_LIST_TIMEOUT_MS,
      ptyIds: [ptyId],
      targetOwnerOnly: true
    })
    const owners = sessions.filter((session) => session.id === ptyId)
    const owner = owners[0]
    return (
      owners.length === 1 &&
      owner.routed !== false &&
      owner.exiting !== true &&
      Boolean(owner.wslDistro?.trim())
    )
  } catch {
    return false
  }
}
