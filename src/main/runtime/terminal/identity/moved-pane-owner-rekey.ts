import type { StoreParts } from '../../../persistence/loading-store/store-parts'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { forgetFailedAgentLaunches } from '../../../agent-launch/agent-launch-pane-attachment'
import { makePaneKey, parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalLeafMoveRequest } from '../../../../shared/workspace-layout/terminal-topology/terminal-leaf-move'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { PaneRestarts } from '../../session-lifecycle/pane-restarts-contract'

type PaneOwners =
  | {
      orchestration: Pick<RuntimeOrchestration, 'getExistingOrchestrationDb'>
      restarts: Pick<PaneRestarts, 'movePaneLaunchFacts'>
    }
  | undefined
type PaneAddress = { tabId: string; leafId: string }

/** Rekey after pane move; log failures and retain the failed owner's old key. False if either transfer fails. */
function rekeyPaneOwners(
  owners: PaneOwners,
  worktreeId: string,
  from: PaneAddress,
  to: PaneAddress,
  ptyId: string | null
): boolean {
  let moved = true
  const fromPaneKey = makePaneKey(from.tabId, from.leafId)
  const toPaneKey = makePaneKey(to.tabId, to.leafId)
  forgetFailedAgentLaunches(worktreeId, { kind: 'pane', ...from })
  if (from.leafId === to.leafId) {
    try {
      owners?.restarts.movePaneLaunchFacts(fromPaneKey, toPaneKey, ptyId)
    } catch (error) {
      console.warn('[pty] moved pane could not transfer its launch status:', error)
    }
  }
  try {
    // The process keeps the pane key baked into its env, so status must alias old to new.
    agentHookServer.transferPaneAuthority(fromPaneKey, toPaneKey, ptyId ?? undefined, Date.now(), {
      authorityVerified: true
    })
  } catch (error) {
    moved = false
    console.warn('[pty] moved pane kept its old agent-status key:', error)
  }
  try {
    owners?.orchestration
      .getExistingOrchestrationDb()
      ?.workerTerminals.rekeyWorkerTerminalResourcePaneKey({
        fromPaneKey,
        toPaneKey
      })
  } catch (error) {
    moved = false
    console.warn('[pty] moved pane kept its old orchestration resource key:', error)
  }
  return moved
}

export function rekeyMovedPaneOwners(owners: PaneOwners, request: TerminalLeafMoveRequest): void {
  rekeyPaneOwners(
    owners,
    request.worktreeId,
    { tabId: request.sourceTabId, leafId: request.leafId },
    { tabId: request.targetTabId, leafId: request.leafId },
    request.ptyId
  )
}

/** Repair duplicate panes once at startup, after this runtime can transfer ownership. */
export async function repairDuplicatePtyPanesOnStart(
  layouts: Pick<StoreParts['layoutCommands'], 'repairDuplicatePtyPanes'>,
  owners: PaneOwners
): Promise<void> {
  try {
    await layouts.repairDuplicatePtyPanes((move) => {
      const from = { tabId: move.tabId, leafId: move.removedLeafId }
      // Match the window: never move an owner already transferred elsewhere.
      const owner = parsePaneKey(
        agentHookServer.resolvePaneAuthorityOwner(makePaneKey(from.tabId, from.leafId))
      )
      if (owner && owner.tabId !== move.tabId) {
        return false
      }
      const to = { tabId: move.tabId, leafId: move.retainedLeafId }
      if (!rekeyPaneOwners(owners, move.worktreeId, from, to, move.ptyId)) {
        throw new Error('pane_owner_transfer_failed')
      }
      return true
    })
  } catch (error) {
    console.warn('[persistence] duplicate-terminal pane repair was not written:', error)
  }
}
