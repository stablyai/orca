import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import type { WorktreeOperationRouteState } from '@/lib/workspace/ownership/worktree-operation-route'
import { isOwnWorkspaceKey } from '@/lib/workspace/ownership/own-workspace-entries'
import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '#shared/file-access/cross-platform-path'
import { wslUncPathToLinux } from '#shared/file-access/wsl-paths'
import { canonicalWorktreeIdentity } from '#shared/worktree/identity'
import type { Worktree } from '#shared/worktree/types'
import type { BrowserTabCreateRequest } from '#shared/browser/workspaces/browser-tab-create-request'
import { getFolderWorkspaceHostId } from '#shared/folder-workspaces/folder-workspace-host-id'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { isBrowserWorkspaceOwnedByPairedServer } from './browser-request-workspace-owner'
import { translate } from '@/i18n/i18n'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

export type ThisDeviceTarget = { worktreeId: string; executionHostId?: ExecutionHostId }

/** A paired host's row calls that host `local` in its own key; the second key names the host. */
function identityKeys(row: Worktree, hostId: ExecutionHostId): string[] {
  const named = row.instanceId
    ? [
        canonicalWorktreeIdentity({
          worktreeId: row.id,
          executionHostId: hostId,
          instanceId: row.instanceId
        })
      ]
    : []
  return row.identity ? [row.identity.key, ...named] : named
}

/** The workspace a CLI selector names, from the rows this window has, or else main's own match. */
export function thisDeviceTargetForSelector(
  state: Pick<AppState, 'worktreesByRepo' | 'folderWorkspaces' | 'projectGroups'>,
  {
    thisDeviceSelector,
    worktreeId
  }: Pick<BrowserTabCreateRequest, 'thisDeviceSelector' | 'worktreeId'>
): ThisDeviceTarget | undefined {
  if (!thisDeviceSelector) {
    return undefined
  }
  const name = thisDeviceSelector.startsWith('id:')
    ? thisDeviceSelector.slice(3)
    : thisDeviceSelector
  const namedPath = normalizeRuntimePathForComparison(
    name.startsWith('path:') ? name.slice('path:'.length) : name
  )
  // By host and id: one host's row can be listed twice.
  const matches = new Map<string, ThisDeviceTarget>()
  if (worktreeId) {
    matches.set(LOCAL_EXECUTION_HOST_ID, { worktreeId })
  }
  const addNamed = (hostId: ExecutionHostId, id: string, path: string, keys: string[]): void => {
    if (
      [id, ...keys.map((key) => `identity:${key}`)].includes(name) ||
      normalizeRuntimePathForComparison(path) === namedPath
    ) {
      matches.set(`${hostId} ${id}`, { worktreeId: id, executionHostId: hostId })
    }
  }
  for (const row of Object.values(selectWorktreesByRepo(state)).flat()) {
    const host = parseExecutionHostId(row.hostId)
    if (host?.kind === 'runtime' || (host?.kind === 'ssh' && !worktreeId)) {
      addNamed(host.id, row.id, row.path, identityKeys(row, host.id))
    }
  }
  for (const folder of selectFolderWorkspaces(state) ?? []) {
    const hostId = getFolderWorkspaceHostId(folder, state.projectGroups)
    const kind = parseExecutionHostId(hostId)?.kind
    // Main leaves a moved folder's id to this window; an SSH host's folder can have the same id.
    if (kind === 'runtime' || (kind === 'ssh' && !worktreeId)) {
      addNamed(hostId, folderWorkspaceKey(folder.id), folder.folderPath, [])
    }
  }
  if (matches.size > 1) {
    throw new Error('selector_ambiguous')
  }
  const [match] = matches.values()
  if (!match) {
    throw new Error('selector_not_found')
  }
  return match
}

function wslHostNotRunningError(): Error {
  return new Error(
    translate(
      'browser.request.wslHostNotRunning',
      "This workspace's WSL host is not running. Open the workspace in Orca to start it."
    )
  )
}

/** The innermost workspace on the folder's own WSL host that contains it. None leaves the page to the
 * workspace the selector names, the caller's own, and is refused without one. */
export function thisDeviceTargetForWslFolder(
  state: Pick<
    AppState,
    | 'worktreesByRepo'
    | 'folderWorkspaces'
    | 'projectGroups'
    | 'runtimeEnvironments'
    | 'wslHostStatuses'
  >,
  {
    thisDeviceWslFolder: wslFolder,
    thisDeviceSelector
  }: Pick<BrowserTabCreateRequest, 'thisDeviceWslFolder' | 'thisDeviceSelector'>
): ThisDeviceTarget | undefined {
  if (!wslFolder) {
    return undefined
  }
  const folderOnHost = new Map<string, string>()
  let hostsReady = true
  for (const entry of state.runtimeEnvironments) {
    const folder = isWslHostRuntimeEnvironment(entry)
      ? wslUncPathToLinux(wslFolder, entry.orcadDeployment.distro)
      : null
    if (folder) {
      hostsReady &&= state.wslHostStatuses[entry.id]?.state === 'ready'
      folderOnHost.set(toRuntimeExecutionHostId(entry.id), folder)
    }
  }
  const rows = [
    ...Object.values(selectWorktreesByRepo(state))
      .flat()
      .map(({ id, path, hostId }) => ({ id, path, hostId: parseExecutionHostId(hostId)?.id })),
    ...(selectFolderWorkspaces(state) ?? []).map((folder) => ({
      id: folderWorkspaceKey(folder.id),
      path: folder.folderPath,
      hostId: getFolderWorkspaceHostId(folder, state.projectGroups)
    }))
  ]
  let depth = 0
  let matches = new Map<string, ThisDeviceTarget>()
  for (const { id, path, hostId } of rows) {
    const folder = hostId && folderOnHost.get(hostId)
    const length = normalizeRuntimePathForComparison(path).length
    if (!folder || length < depth || !isPathInsideOrEqual(path, folder)) {
      continue
    }
    if (length > depth) {
      depth = length
      matches = new Map()
    }
    matches.set(`${hostId} ${id}`, { worktreeId: id, executionHostId: hostId })
  }
  if (matches.size > 1) {
    throw new Error('selector_ambiguous')
  }
  const [match] = matches.values()
  // A host that has not connected since Orca started can have workspaces not listed yet.
  if (!match && !hostsReady) {
    throw wslHostNotRunningError()
  }
  if (!match && !thisDeviceSelector) {
    throw new Error(
      translate(
        'browser.request.noWorkspaceForWslFolder',
        'Orca lists no workspace that contains {{folder}}. Pass --worktree to name one.',
        { folder: wslFolder }
      )
    )
  }
  return match
}

/** Checks that a page on this computer's network may open in the workspace, and names its host. */
export function assertThisDeviceTarget(
  state: Omit<WorktreeOperationRouteState, 'runtimeEnvironments'> &
    Pick<AppState, 'wslHostStatuses' | 'runtimeEnvironments'>,
  target: ThisDeviceTarget
): ThisDeviceTarget {
  const owner = resolveOwner(state, {
    workspaceId: target.worktreeId,
    ...(target.executionHostId ? { hostId: target.executionHostId } : {})
  })
  const authority = owner.kind === 'resolved' ? owner.owner : null
  // An SSH host's page may browse through that host, also when a paired computer owns it.
  if (
    !isOwnWorkspaceKey(target.worktreeId) ||
    owner.kind === 'ambiguous' ||
    (authority && authority.at !== LOCAL_EXECUTION_HOST_ID)
  ) {
    throw new Error(
      translate(
        'browser.request.notOnThisDevice',
        'This workspace cannot open a tab on this device. Leave out --on-this-device to use its own browser setting.'
      )
    )
  }
  if (authority?.endpoint.kind !== 'environment') {
    return target
  }
  const { environmentId } = authority.endpoint
  const isWslHost = state.runtimeEnvironments.some(
    (entry) => entry.id === environmentId && isWslHostRuntimeEnvironment(entry)
  )
  // No status yet means it has not connected since Orca started.
  if (isWslHost && state.wslHostStatuses[environmentId]?.state !== 'ready') {
    throw wslHostNotRunningError()
  }
  return {
    worktreeId: target.worktreeId,
    executionHostId: toRuntimeExecutionHostId(environmentId)
  }
}

/** Why a create may not open here: a paired server's pages are its own, unless asked for this device. */
export function createsOnPairedServer(
  state: WorktreeOperationRouteState,
  data: Pick<BrowserTabCreateRequest, 'onThisDevice' | 'worktreeId'>,
  worktreeId: string
): boolean {
  // Only the fallback: main resolved an explicit id against its own catalog already.
  return (
    !data.onThisDevice &&
    !data.worktreeId &&
    isBrowserWorkspaceOwnedByPairedServer(state, worktreeId)
  )
}
