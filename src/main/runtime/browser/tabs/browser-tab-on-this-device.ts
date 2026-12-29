import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { WORKSPACE_ON_OTHER_RUNTIME } from '#shared/remote-runtime/protocol/preflight-runtime-capabilities'
import { BrowserError } from '../../../browser/browser-error'
import { remoteCliBrowserScopeWorkspaceId } from '../../desktop-browser-bridge/remote-cli-browser-scope'
import { WORKSPACE_SELECTOR_NOT_FOUND } from '../../workspaces/catalog/workspace-selector-candidates'
import type { RuntimeBrowserCommandHost } from '../commands/browser-command-contracts'

/** Only a command run on the desktop's own computer may open a page on that computer's network. */
export function assertOpensOnThisDevice(
  host: Pick<RuntimeBrowserCommandHost, 'getAvailableAuthoritativeWindowId'>,
  isPairedOrRemoteCaller: boolean
): void {
  if (isPairedOrRemoteCaller || remoteCliBrowserScopeWorkspaceId() !== undefined) {
    throw new BrowserError(
      'invalid_argument',
      '--on-this-device works only from the computer whose Orca desktop shows the tab.'
    )
  }
  if (host.getAvailableAuthoritativeWindowId() === null) {
    throw new BrowserError(
      'invalid_argument',
      '--on-this-device needs an Orca desktop window on this computer.'
    )
  }
}

/** A workspace this runtime does not own is left to the window, which lists its paired hosts' too. */
export async function resolveWorkspaceForThisDevice(
  host: Pick<RuntimeBrowserCommandHost, 'resolveBrowserWorkspace'>,
  selector: string
): Promise<{ id: string; hostId?: ExecutionHostId } | undefined> {
  try {
    return await host.resolveBrowserWorkspace(selector)
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message === WORKSPACE_SELECTOR_NOT_FOUND ||
        error.message === WORKSPACE_ON_OTHER_RUNTIME)
    ) {
      return undefined
    }
    throw error
  }
}
