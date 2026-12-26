import { toRuntimeExecutionHostId } from '../../shared/execution-host/execution-host'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type {
  RuntimeTerminalFocus,
  RuntimeTerminalShow
} from '../../shared/terminal/runtime/runtime-terminal-contracts'
import { isUnobservedTerminalExit } from '../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { RuntimeTerminalReveal } from '../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import { RuntimeClient } from '../runtime/client'
import { resolveEnvironment } from '../runtime/pairing/environments'

// Just past the desktop's own 10 s wait for its window, so a stalled step still leaves the server to ask.
const REVEAL_STEP_TIMEOUT_MS = 12_000

/** Show a paired server's terminal in this machine's desktop app; null when it was not shown here. */
export async function revealPairedTerminalOnLocalDesktop(
  client: RuntimeClient,
  handle: string
): Promise<RuntimeRpcSuccess<{ focus: RuntimeTerminalFocus }> | null> {
  if (!client.environmentSelector) {
    return null
  }
  try {
    const environment = await resolveEnvironment(client.userDataPath, client.environmentSelector)
    const shown = await client.call<{ terminal: RuntimeTerminalShow }>(
      'terminal.show',
      { terminal: handle },
      { timeoutMs: REVEAL_STEP_TIMEOUT_MS }
    )
    const { worktreeId, tabId, leafId, orphaned, connected, exitCause, verdict } =
      shown.result.terminal
    // Servers up to v1.4.309 still name the closed tab of an exited terminal; a verdict vouches for the pane.
    const exited = !verdict && !connected && exitCause && !isUnobservedTerminalExit(exitCause)
    // Only the server can give a tabless terminal a tab, or refuse an exited one.
    if (orphaned || exited) {
      return null
    }
    const desktop = new RuntimeClient(client.userDataPath, REVEAL_STEP_TIMEOUT_MS, null, null)
    const revealed = await desktop.call<{ reveal: RuntimeTerminalReveal }>('terminal.reveal', {
      worktreeId,
      tabId,
      leafId,
      executionHostId: toRuntimeExecutionHostId(environment.id)
    })
    return revealed.result.reveal.navigated
      ? { ...shown, result: { focus: { handle, tabId, worktreeId, navigated: true } } }
      : null
  } catch {
    return null
  }
}
