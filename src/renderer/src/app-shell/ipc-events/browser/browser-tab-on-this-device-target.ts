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
import { canonicalWorktreeIdentity } from '#shared/worktree/identity'
import type { Worktree } from '#shared/worktree/types'
import { wslMovedRepoOfLocalWorktree } from '#shared/wsl-move/wsl-moved-project'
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

/** The workspace a CLI selector names, from the rows this window has; `mainWorktreeId` is main's own match. */
export function thisDeviceTargetForSelector(
  state: Pick<AppState, 'worktreesByRepo' | 'folderWorkspaces' | 'wslMovedProjects'>,
  selector: string,
  mainWorktreeId: string | undefined
): ThisDeviceTarget {
  const name = selector.startsWith('id:') ? selector.slice(3) : selector
  const matches: ThisDeviceTarget[] = []
  for (const row of Object.values(selectWorktreesByRepo(state)).flat()) {
    const host = parseExecutionHostId(row.hostId)
    if (host?.kind !== 'runtime') {
      // Main still knows a moved project's old workspace, whose key its new one may share.
      if (
        row.id === mainWorktreeId &&
        !wslMovedRepoOfLocalWorktree(state.wslMovedProjects, row.id)
      ) {
        matches.push({ worktreeId: row.id })
      }
      continue
    }
    const names = [
      row.id,
      row.path,
      `path:${row.path}`,
      ...identityKeys(row, host.id).map((key) => `identity:${key}`)
    ]
    if (names.includes(name)) {
      matches.push({ worktreeId: row.id, executionHostId: host.id })
    }
  }
  for (const folder of selectFolderWorkspaces(state) ?? []) {
    const key = folderWorkspaceKey(folder.id)
    const host = parseExecutionHostId(folder.executionHostId)
    if (
      host?.kind === 'runtime' &&
      [key, folder.folderPath, `path:${folder.folderPath}`].includes(name)
    ) {
      matches.push({ worktreeId: key, executionHostId: host.id })
    }
  }
  if (matches.length > 1) {
    throw new Error('selector_ambiguous')
  }
  const match = matches[0] ?? (mainWorktreeId ? { worktreeId: mainWorktreeId } : undefined)
  if (!match) {
    throw new Error('selector_not_found')
  }
  return match
}

/** Checks that a page on this computer's network may open in the workspace, and names its host. */
export function assertThisDeviceTarget(
  state: WorktreeOperationRouteState & Pick<AppState, 'wslHostStatuses'>,
  target: ThisDeviceTarget
): ThisDeviceTarget {
  const owner = resolveOwner(state, {
    workspaceId: target.worktreeId,
    ...(target.executionHostId ? { hostId: target.executionHostId } : {})
  })
  const authority = owner.kind === 'resolved' ? owner.owner : null
  // An SSH host's page may browse through that host, which is not this device.
  if (
    !isOwnWorkspaceKey(target.worktreeId) ||
    owner.kind === 'ambiguous' ||
    (authority?.endpoint.kind === 'self' && authority.at !== LOCAL_EXECUTION_HOST_ID)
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
  const wslHost = state.wslHostStatuses[environmentId]
  if (wslHost && wslHost.state !== 'ready') {
    throw new Error(
      translate(
        'browser.request.wslHostNotRunning',
        "This workspace's WSL host is not running. Open the workspace in Orca to start it."
      )
    )
  }
  return {
    worktreeId: target.worktreeId,
    executionHostId: toRuntimeExecutionHostId(environmentId)
  }
}
