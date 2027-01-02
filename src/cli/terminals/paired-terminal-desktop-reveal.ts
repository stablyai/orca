import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeTerminalFocus } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { isUnobservedTerminalExit } from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import { RuntimeClient } from '../runtime/client'
import { relayedWslRouteFor } from '../runtime/connection/relayed-wsl-route-id'
import { resolveEnvironment } from '../runtime/pairing/environments'

// Just past the desktop's own 10 s wait for its window, so a stalled step still leaves the server to ask.
export const REVEAL_STEP_TIMEOUT_MS = 12_000

async function resolveLocalDesktopEnvironmentId(client: RuntimeClient): Promise<string | null> {
  if (!client.environmentSelector) {
    return null
  }
  const relayed = relayedWslRouteFor(client.environmentSelector)
  if (relayed) {
    const parent = await resolveEnvironment(client.userDataPath, relayed.pairedEnvironmentId)
    return toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: parent.id,
      hostEnvironmentId: relayed.hostEnvironmentId
    })
  }
  const environment = await resolveEnvironment(client.userDataPath, client.environmentSelector)
  return environment.id
}

/** Show a paired server's workspace in this machine's desktop app; false when it was not shown here. */
export async function revealPairedWorktreeOnLocalDesktop(
  client: RuntimeClient,
  worktreeId: string
): Promise<boolean> {
  try {
    const environmentId = await resolveLocalDesktopEnvironmentId(client)
    if (!environmentId) {
      return false
    }
    return await revealOnLocalDesktop(client, environmentId, { worktreeId })
  } catch {
    // Also an older app here, which refuses a reveal that names no tab.
    return false
  }
}

/** Show a paired server's terminal in this machine's desktop app; null when it was not shown here. */
export async function revealPairedTerminalOnLocalDesktop(
  client: RuntimeClient,
  handle: string
): Promise<RuntimeRpcSuccess<{ focus: RuntimeTerminalFocus }> | null> {
  try {
    const environmentId = await resolveLocalDesktopEnvironmentId(client)
    if (!environmentId) {
      return null
    }
    const shown = await client.call(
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
    return (await revealOnLocalDesktop(client, environmentId, { worktreeId, tabId, leafId }))
      ? { ...shown, result: { focus: { handle, tabId, worktreeId, navigated: true } } }
      : null
  } catch {
    return null
  }
}

/** Show a paired server's newly launched agent chat or terminal tab in this machine's desktop app. */
export async function revealPairedAgentTabOnLocalDesktop(
  client: RuntimeClient,
  target: { worktreeId: string; tabId: string; leafId?: string | null }
): Promise<boolean> {
  try {
    const environmentId = await resolveLocalDesktopEnvironmentId(client)
    if (!environmentId) {
      return false
    }
    return await revealOnLocalDesktop(client, environmentId, {
      worktreeId: target.worktreeId,
      tabId: target.tabId,
      ...(target.leafId ? { leafId: target.leafId } : {})
    })
  } catch {
    return false
  }
}

async function revealOnLocalDesktop(
  client: RuntimeClient,
  environmentId: string,
  target: { worktreeId: string; tabId?: string; leafId?: string }
): Promise<boolean> {
  const desktop = new RuntimeClient(client.userDataPath, REVEAL_STEP_TIMEOUT_MS, null, null)
  const { result } = await desktop.call('terminal.reveal', {
    ...target,
    executionHostId: toRuntimeExecutionHostId(environmentId)
  })
  return result.reveal.navigated
}
