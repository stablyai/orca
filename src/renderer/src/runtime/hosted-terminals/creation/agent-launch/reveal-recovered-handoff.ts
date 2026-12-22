import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { activateWebRuntimeSessionTab } from '../../../web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle'
import type { WebSessionIntentOwner } from '../../../web-session-tabs-sync/identity/web-session-intent-owner'
import { webTerminalMirroredTabId } from '../../placement/web-session-terminal-placement'
import type { CreatedAgentTerminalIdentity } from '../terminal-create-contracts'
import { createdTerminalLeafId } from '../web-runtime-terminal-identity'

export async function revealRecoveredHandoff(
  owner: WebSessionIntentOwner,
  worktreeId: string,
  terminal: CreatedAgentTerminalIdentity,
  current: () => boolean
): Promise<boolean> {
  if (!terminal.tabId || owner.pairingRevision === undefined || !current()) {
    return false
  }
  const activated = await activateWebRuntimeSessionTab({
    worktreeId,
    tabId: webTerminalMirroredTabId(terminal.tabId),
    leafId: createdTerminalLeafId(terminal),
    environmentId: owner.environmentId,
    expectedPairingRevision: owner.pairingRevision
  })
  return (
    activated &&
    current() &&
    activateAndRevealWorkspace(worktreeId, {
      executionHostId: toRuntimeExecutionHostId(owner.environmentId),
      providesInitialSurface: true
    }) !== false
  )
}
