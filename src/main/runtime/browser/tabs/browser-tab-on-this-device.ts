import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  folderIdOfSelector,
  folderWorkspaceKey,
  parseWorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import { canonicalWorktreeIdentity } from '#shared/worktree/identity'
import {
  isWslMoveWorkspaceHostOwned,
  wslMoveHostDistro
} from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { WORKSPACE_ON_OTHER_RUNTIME } from '#shared/remote-runtime/protocol/preflight-runtime-capabilities'
import { BrowserError } from '../../../browser/browser-error'
import { remoteCliBrowserScopeWorkspaceId } from '../../desktop-browser-bridge/remote-cli-browser-scope'
import { WORKSPACE_SELECTOR_NOT_FOUND } from '../../workspaces/catalog/workspace-selector-candidates'
import type { BrowserPageCreationPlacement } from '#shared/browser/client-hosting/browser-client-host-placement'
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

type ThisDeviceWorkspace = {
  /** This runtime's own match; absent when only the window can know the workspace. */
  workspace?: { id: string; hostId?: ExecutionHostId }
  /** What the window looks up among its paired hosts' workspaces. */
  selector: string
}

/** A workspace this runtime does not own is left to the window, which lists its paired hosts' too. */
export async function resolveWorkspaceForThisDevice(
  host: Pick<RuntimeBrowserCommandHost, 'resolveBrowserWorkspace'>,
  selector: string
): Promise<ThisDeviceWorkspace> {
  const folderWorkspaceId = folderIdOfSelector(selector)
  // Asked first: resolving a moved folder's old row would look for its folder in the stopped distro.
  if (folderWorkspaceId && wslMoveHostDistro({ folderWorkspaceId })) {
    return { selector: folderWorkspaceKey(folderWorkspaceId) }
  }
  let workspace: Awaited<ReturnType<typeof host.resolveBrowserWorkspace>>
  try {
    workspace = await host.resolveBrowserWorkspace(selector)
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message === WORKSPACE_SELECTOR_NOT_FOUND ||
        error.message === WORKSPACE_ON_OTHER_RUNTIME)
    ) {
      return { selector }
    }
    throw error
  }
  const { id, hostId = LOCAL_EXECUTION_HOST_ID, instanceId } = workspace
  if (hostId !== LOCAL_EXECUTION_HOST_ID || !isWslMoveWorkspaceHostOwned(id)) {
    return { workspace, selector }
  }
  // The desktop keeps a moved project's rows; the workspace on the host has the same instance id.
  if (parseWorkspaceKey(id)?.type === 'folder') {
    return { selector: id }
  }
  if (!instanceId) {
    throw new Error(WORKSPACE_SELECTOR_NOT_FOUND)
  }
  return {
    selector: `identity:${canonicalWorktreeIdentity({ worktreeId: id, executionHostId: hostId, instanceId })}`
  }
}

type ResolvedBrowserWorkspace = Awaited<
  ReturnType<RuntimeBrowserCommandHost['resolveBrowserWorkspace']>
>

/** The workspace a create names; for this device, also what the window looks it up by. */
export async function resolveTabCreateWorkspace(
  host: Pick<
    RuntimeBrowserCommandHost,
    'getAvailableAuthoritativeWindowId' | 'resolveBrowserWorkspace'
  >,
  { placement, worktree }: { placement?: BrowserPageCreationPlacement; worktree?: string },
  isPairedOrRemoteCaller: boolean
): Promise<{
  onThisDevice: boolean
  worktree?: ResolvedBrowserWorkspace
  thisDeviceSelector?: string
  thisDeviceWslFolder?: string
}> {
  if (placement?.kind !== 'thisDevice') {
    return {
      onThisDevice: false,
      ...(worktree ? { worktree: await host.resolveBrowserWorkspace(worktree) } : {})
    }
  }
  assertOpensOnThisDevice(host, isPairedOrRemoteCaller)
  const thisDeviceWslFolder = placement.wslFolder
  if (!worktree) {
    return { onThisDevice: true, thisDeviceWslFolder }
  }
  // Beside a folder, `worktree` is only the fallback: its stopped distro must not block the folder's.
  const named = await resolveWorkspaceForThisDevice(host, worktree).catch((error: unknown) => {
    if (thisDeviceWslFolder) {
      return undefined
    }
    throw error
  })
  // The window can close during the lookup; without one the page would open unseen.
  assertOpensOnThisDevice(host, isPairedOrRemoteCaller)
  return {
    onThisDevice: true,
    worktree: named?.workspace,
    thisDeviceSelector: named?.selector,
    thisDeviceWslFolder
  }
}
