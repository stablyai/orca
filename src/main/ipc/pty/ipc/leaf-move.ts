import type { OptionalStorePartsPick } from '../../../persistence/loading-store/store-parts'
import { getPtyIpc } from '../../../runtime/terminal/pty/pty-host-bindings'
import type { Store } from '../../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { rekeyMovedPaneOwners } from '../../../runtime/terminal/identity/moved-pane-owner-rekey'
import { commitRelayedPaneMove } from '../../../window/renderer-relays/terminal-pane-move-commit-fence'
import {
  isTerminalLeafMoveRequest,
  type TerminalLeafMoveRequest,
  type TerminalLeafMoveResult
} from '../../../../shared/workspace-layout/terminal-topology/terminal-leaf-move'

/** Durable move first; agent-status and orchestration keys follow only a committed move. */
export async function commitLeafMoveAndRekey(
  deps: {
    store?: OptionalStorePartsPick<{ ptyBindings: 'moveTerminalLeafToNewTab' }>
    runtime?: OrcaRuntimeService
  },
  request: TerminalLeafMoveRequest
): Promise<TerminalLeafMoveResult> {
  const { worktreeId, sourceTabId, leafId } = request
  const pending = deps.runtime?.parts.restarts.pendingPaneMove(
    worktreeId,
    sourceTabId,
    leafId,
    request.ptyId
  )
  if (pending) {
    const ptyId = await pending
    if (!ptyId) {
      return { status: 'refused', reason: 'pty_mismatch' }
    }
    request = { ...request, ptyId }
  }
  const admit = () => !deps.runtime?.parts.restarts.isPaneReplacing(worktreeId, sourceTabId, leafId)
  const result = (await deps.store?.parts?.ptyBindings?.moveTerminalLeafToNewTab?.(
    request,
    admit
  )) ?? {
    status: 'not_held'
  }
  // A window-only move would still attach the terminal the drag began with.
  if (pending && result.status === 'not_held') {
    return { status: 'refused', reason: 'pty_mismatch' }
  }
  if (result.status !== 'moved') {
    return result
  }
  rekeyMovedPaneOwners(deps.runtime?.parts, { ...request, ptyId: result.ptyId })
  return result
}

export function installPtyLeafMoveIpcHandler(deps: {
  store?: Store
  runtime?: OrcaRuntimeService
}): void {
  getPtyIpc().handle('pty:moveLeafToNewTab', async (event, args: unknown) => {
    if (!isTerminalLeafMoveRequest(args)) {
      return { status: 'refused', reason: 'invalid_request' } satisfies TerminalLeafMoveResult
    }
    return commitRelayedPaneMove(event.sender, args.targetTabId, () =>
      commitLeafMoveAndRekey(deps, args)
    )
  })
}
