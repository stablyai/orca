import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeWorktreeRecord,
  RuntimeWorktreeRemoveResult,
  RuntimeWorktreeSetResult
} from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import {
  FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY,
  PROJECT_GROUP_FOLDER_ARCHIVE_RUNTIME_CAPABILITY,
  WORKTREE_REMOVE_REPLY_BEFORE_CALLER_STOP_RUNTIME_CAPABILITY
} from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import {
  worktreeRemovalReplyTimeoutMs,
  type ArchiveHookOverride,
  type ArchiveHookSkipped
} from '../../shared/worktree/removal/archive-hook-removal-gate'
import {
  folderIdOfSelector,
  folderWorkspaceKey
} from '../../shared/workspace/identity/workspace-scope'
import { formatWorktreeShow } from './workspace-format'
import { printHookWarning } from './worktree-removal-warnings'
import { printResult } from '../output/command-result-output'
import { getOptionalStringFlag, getOptionalStringFlagAllowingEmpty } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { getWorktreeReadFlags } from './worktree-unread-flag'
import { muteAfterSet } from './worktree-notification-mute'
import {
  callerStopUnsupportedError,
  findCallerInRemovalTarget
} from './worktree-removal-caller-in-target'
import { formatCallerStopAccepted } from './worktree-removal-outcome'

type Flags = Map<string, string | boolean>

const LINK_FLAGS = ['issue', 'pr', 'linear-issue', 'gitlab-issue', 'gitlab-mr'] as const

/** Refuses, before any request, a flag that has no folder workspace meaning. */
function refuseFolderFlags(flags: Flags, refusals: readonly [string, string][]): void {
  const refused = refusals.find(([flag]) => flags.has(flag))
  if (refused) {
    throw new RuntimeClientError('invalid_argument', `--${refused[0]} ${refused[1]}`)
  }
}

async function showFolderWorkspace(
  client: RuntimeClient,
  folderId: string
): Promise<RuntimeRpcSuccess<{ worktree: RuntimeWorktreeRecord }>> {
  return client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
    worktree: folderWorkspaceKey(folderId),
    matchFolderWorkspaces: true
  })
}

/** Older Orcas edit the first folder that shares an id and delete every one, so they are refused before any change. */
async function assertUniqueIdMutationSupported(client: RuntimeClient): Promise<RuntimeStatus> {
  const status = await client.call<RuntimeStatus>('status.get')
  if (
    !status.result.capabilities?.includes(FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY)
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca cannot change folder workspaces from the CLI safely. Update Orca on the computer that owns the folder workspace. Nothing was changed.'
    )
  }
  return status.result
}

function folderGone(folderId: string, serverFlag?: string): RuntimeClientError {
  return new RuntimeClientError(
    'selector_not_found',
    `Folder workspace ${folderWorkspaceKey(folderId)} no longer exists. Run orca worktree ps --json${serverFlag ? ` ${serverFlag}` : ''} to list workspaces.`
  )
}

/** `worktree set` on a folder workspace, through the folder workspace update RPC. False for any other selector. */
export async function setIfFolderWorkspace(
  client: RuntimeClient,
  flags: Flags,
  selector: string,
  json: boolean
): Promise<boolean> {
  const folderId = folderIdOfSelector(selector)
  if (folderId === undefined) {
    return false
  }
  printResult(await setFolderWorkspace(client, flags, folderId), json, formatWorktreeShow)
  return true
}

async function setFolderWorkspace(
  client: RuntimeClient,
  flags: Flags,
  folderId: string
): Promise<RuntimeRpcSuccess<RuntimeWorktreeSetResult>> {
  const key = folderWorkspaceKey(folderId)
  const serverFlag = followUpServerFlag(flags)
  const suffix = serverFlag ? ` ${serverFlag}` : ''
  refuseFolderFlags(flags, [
    [
      'parent-worktree',
      `does not apply: a folder workspace cannot have a parent. To nest a worktree under it, run orca worktree set --worktree <child> --parent-worktree ${key}${suffix}.`
    ],
    ['no-parent', 'does not apply: a folder workspace never has a parent.'],
    ...LINK_FLAGS.map((flag): [string, string] => [
      flag,
      `does not apply to a folder workspace. Link it with orca reference add <url> --worktree ${key}${suffix}.`
    ])
  ])
  const displayName = getOptionalStringFlagAllowingEmpty(flags, 'display-name')
  // A folder workspace has no automatic name, so a blank name would be a silent no-op.
  if (displayName !== undefined && displayName.trim() === '') {
    throw new RuntimeClientError(
      'invalid_argument',
      '--display-name cannot be blank for a folder workspace: it has no automatic name to return to. Pass the name to show.'
    )
  }
  const comment = getOptionalStringFlagAllowingEmpty(flags, 'comment')
  const workspaceStatus = getOptionalStringFlag(flags, 'workspace-status')
  const { isUnread } = getWorktreeReadFlags(flags)
  await assertUniqueIdMutationSupported(client)
  const updated = await client.call<{ folderWorkspace: FolderWorkspace | null }>(
    'folderWorkspace.update',
    {
      folderWorkspaceId: folderId,
      requireUniqueId: true,
      updates: {
        ...(displayName !== undefined ? { name: displayName } : {}),
        ...(comment !== undefined ? { comment } : {}),
        ...(workspaceStatus !== undefined ? { workspaceStatus } : {}),
        ...(isUnread !== undefined ? { isUnread } : {})
      }
    }
  )
  if (!updated.result.folderWorkspace) {
    throw folderGone(folderId, serverFlag)
  }
  // Before the mute, so a connection lost during it still prints the saved result.
  let shown: RuntimeRpcSuccess<RuntimeWorktreeSetResult>
  try {
    shown = await showFolderWorkspace(client, folderId)
  } catch (error) {
    // A failed readback must not skip the requested mute, nor hide that the update was saved.
    const changed = await muteAfterSet(client, flags, key)
    const mutedNote =
      changed.notificationsMuted === undefined
        ? ''
        : ` and notifications ${changed.notificationsMuted ? 'muted' : 'unmuted'}`
    console.error(
      `error: the changes were saved${mutedNote}, but Orca could not show the folder workspace.`
    )
    throw error
  }
  const muted = await muteAfterSet(client, flags, key)
  return { ...shown, result: { ...shown.result, ...muted } }
}

/** `worktree rm` on a folder workspace: Orca forgets it; the folder stays on disk. False for any other selector. */
export async function removeIfFolderWorkspace(
  client: RuntimeClient,
  flags: Flags,
  selector: string,
  json: boolean
): Promise<boolean> {
  const folderId = folderIdOfSelector(selector)
  if (folderId === undefined) {
    return false
  }
  const result = await removeFolderWorkspace(client, flags, folderId)
  printHookWarning(result.result, json)
  printResult(result, json, (value) =>
    value.stopsCaller
      ? formatCallerStopAccepted('then stops listing it; the folder stays on disk.')
      : 'removed: true\nOrca no longer lists this folder workspace; the folder stays on disk.'
  )
  return true
}

async function removeFolderWorkspace(
  client: RuntimeClient,
  flags: Flags,
  folderId: string
): Promise<RuntimeRpcSuccess<RuntimeWorktreeRemoveResult>> {
  refuseFolderFlags(flags, [['delete-branch', 'does not apply: a folder workspace has no branch.']])
  const runHooks = flags.get('run-hooks') === true
  const allowFailedArchiveHook = flags.get('allow-failed-archive-hook') === true
  if (allowFailedArchiveHook && !runHooks) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--allow-failed-archive-hook requires --run-hooks.'
    )
  }
  const status = await assertUniqueIdMutationSupported(client)
  if (runHooks) {
    if (!status.capabilities?.includes(PROJECT_GROUP_FOLDER_ARCHIVE_RUNTIME_CAPABILITY)) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'Update Orca on the computer that owns this folder workspace to run its Archive script. Nothing was changed.'
      )
    }
  }
  const key = folderWorkspaceKey(folderId)
  const caller = await findCallerInRemovalTarget(client, { id: key })
  if (
    caller &&
    !status.capabilities?.includes(WORKTREE_REMOVE_REPLY_BEFORE_CALLER_STOP_RUNTIME_CAPABILITY)
  ) {
    throw callerStopUnsupportedError(caller, key)
  }
  const removal = await client.call<{
    deleted: boolean
    stopsCaller?: true
    archiveHookOverride?: ArchiveHookOverride
    archiveHookSkipped?: ArchiveHookSkipped
  }>(
    'folderWorkspace.delete',
    {
      folderWorkspaceId: folderId,
      requireUniqueId: true,
      ...(runHooks ? { runHooks, allowFailedArchiveHook } : {}),
      // The host answers once every refusal passed, then stops the caller and forgets the row.
      ...(caller ? { replyBeforeCallerStop: true } : {})
    },
    { timeoutMs: worktreeRemovalReplyTimeoutMs(runHooks) }
  )
  const { stopsCaller } = removal.result
  if (!removal.result.deleted && !stopsCaller) {
    throw folderGone(folderId, followUpServerFlag(flags))
  }
  return {
    ...removal,
    result: {
      removed: !stopsCaller,
      ...(stopsCaller ? { removing: true, stopsCaller } : {}),
      ...(removal.result.archiveHookOverride
        ? { archiveHookOverride: removal.result.archiveHookOverride }
        : {}),
      ...(removal.result.archiveHookSkipped
        ? { archiveHookSkipped: removal.result.archiveHookSkipped }
        : {})
    }
  }
}

export function refuseFolderWorkspaceActivation(folderId: string, serverFlag?: string): never {
  throw new RuntimeClientError(
    'invalid_argument',
    `Activating a folder workspace from the CLI is not supported yet. Open it from the Orca sidebar, or inspect it with orca worktree show --worktree ${folderWorkspaceKey(folderId)} --json${serverFlag ? ` ${serverFlag}` : ''}.`
  )
}
