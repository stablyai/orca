import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeTerminalClose } from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { unwrapRuntimeRpcResult } from '../../rpc/calls/runtime-rpc-result'
import { parseRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { callAcceptedServer } from '../../rpc/compatibility/too-old-servers'
import { isWebRuntimeSessionActive } from '../../web-session-tabs-sync/identity/web-runtime-session-environment'
import { redrawServerLayoutWorkspace } from '../../workspace-layout/server/server-layout-apply-routes'

/** `worktreeId`: the pane's workspace, whose server frames redraw a pane the server kept. */
export function closeWebRuntimeTerminal(
  ptyId: string | null | undefined,
  worktreeId?: string
): boolean {
  if (!ptyId) {
    return false
  }
  const remote = parseRemoteRuntimePtyId(ptyId)
  const environmentId = remote?.environmentId?.trim()
  if (!remote || !environmentId || !isWebRuntimeSessionActive(environmentId)) {
    return false
  }

  // Close host terminal first or later authoritative snapshots resurrect the pane.
  void callAcceptedServer({
    selector: environmentId,
    method: 'terminal.close',
    params: {
      terminal: remote.handle
    },
    timeoutMs: 15_000
  })
    .then((response) => {
      unwrapRuntimeRpcResult(response as RuntimeRpcResponse<{ close: RuntimeTerminalClose }>)
    })
    .catch((error) => {
      // The window already dropped the pane; the server's frames draw what it kept.
      if (worktreeId) {
        redrawServerLayoutWorkspace(environmentId, worktreeId)
      }
      console.warn('[web-runtime-session] failed to close terminal pane:', errorMessage(error))
    })
  return true
}
