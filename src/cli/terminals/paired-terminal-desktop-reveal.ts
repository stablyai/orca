import { toRuntimeExecutionHostId } from '../../shared/execution-host/execution-host'
import type { RuntimeTerminalShow } from '../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeTerminalReveal } from '../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import { isRendererUnavailable } from '../files/file-open-call'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveEnvironment } from '../runtime/pairing/environments'

/** A paired server's workspace, or one pane of it (null tab: the workspace on its last tab). */
type PairedPane = { worktreeId: string; tabId: string | null; leafId: string | null }

/** What the Orca window on this computer did, in `worktree activate`'s host window terms. */
export type ThisComputerWindow = 'requested' | 'none' | 'unavailable'

/** --here: show a paired server's target only in the Orca window on this computer. */
export function wantsThisComputerWindow(
  flags: Map<string, string | boolean>,
  client: RuntimeClient
): boolean {
  if (!flags.has('here') || !client.isRemote) {
    // Without a paired server, the host window is already this computer's.
    return false
  }
  if (!client.environmentSelector) {
    throw new RuntimeClientError('invalid_argument', '--here needs --environment <name>.')
  }
  return true
}

/** When a paired server did not confirm showing a terminal, ask this machine's desktop app to reveal it. */
export async function revealPairedTerminalOnLocalDesktop(
  client: RuntimeClient,
  handle: string
): Promise<boolean> {
  return revealPairedPaneOnLocalDesktop(client, async () => {
    const { terminal } = (
      await client.call<{ terminal: RuntimeTerminalShow }>('terminal.show', { terminal: handle })
    ).result
    return terminal
  })
}

/** Ask this machine's desktop app to show a paired server's pane; true only when it did. */
export async function revealPairedPaneOnLocalDesktop(
  client: RuntimeClient,
  pane: () => Promise<PairedPane>
): Promise<boolean> {
  return (await askThisComputerWindow(client, pane)) === 'requested'
}

/** Ask this machine's desktop app to show a paired server's pane: `requested` only when it did,
 *  `none` when no Orca window runs here, `unavailable` when it did not show it. */
export async function askThisComputerWindow(
  client: RuntimeClient,
  pane: () => Promise<PairedPane>
): Promise<ThisComputerWindow> {
  if (!client.environmentSelector) {
    return 'unavailable'
  }
  try {
    const environment = await resolveEnvironment(client.userDataPath, client.environmentSelector)
    const { worktreeId, tabId, leafId } = await pane()
    // A terminal with no tab (`pty:<id>`) has nothing a window here could show.
    if (tabId !== null && (!tabId || tabId.startsWith('pty:'))) {
      return 'unavailable'
    }
    const desktop = new RuntimeClient(client.userDataPath, undefined, null, null)
    const revealed = await desktop.call<{ reveal: RuntimeTerminalReveal }>('terminal.reveal', {
      worktreeId,
      ...(tabId ? { tabId } : {}),
      ...(leafId ? { leafId } : {}),
      executionHostId: toRuntimeExecutionHostId(environment.id)
    })
    return revealed.result.reveal.navigated ? 'requested' : 'unavailable'
  } catch (error) {
    const noWindowHere =
      (error instanceof RuntimeClientError && error.code === 'runtime_unavailable') ||
      isRendererUnavailable(error)
    return noWindowHere ? 'none' : 'unavailable'
  }
}
