import { CLI_GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { WORKTREE_SET_COMMAND_SPEC } from '../specs/worktree-set'
import { printResult } from '../output/command-result-output'
import { annotateShown } from './worktree-address-annotation'
import { formatWorktreeShow } from './workspace-format'
import {
  folderIdOfSelector,
  folderWorkspaceKey
} from '../../shared/workspace/identity/workspace-scope'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

const MUTE_METHOD = 'ui.setWorkspaceNotificationMuted'
const NOT_METADATA_FLAGS = new Set([
  ...CLI_GLOBAL_FLAGS,
  'worktree',
  'parent-environment',
  'mute-notifications',
  'unmute-notifications'
])

/** Whether `worktree set` has a metadata change besides the mute, so a mute alone writes no metadata. */
export function hasWorktreeSetChanges(flags: Map<string, string | boolean>): boolean {
  return WORKTREE_SET_COMMAND_SPEC.allowedFlags.some(
    (flag) => !NOT_METADATA_FLAGS.has(flag) && flags.has(flag)
  )
}

export function getNotificationMuteFlag(flags: Map<string, string | boolean>): boolean | undefined {
  const mute = flags.get('mute-notifications') === true
  const unmute = flags.get('unmute-notifications') === true
  if (mute && unmute) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Choose either --mute-notifications or --unmute-notifications, not both.'
    )
  }
  return mute ? true : unmute ? false : undefined
}

/** The key the per-workspace mute map uses: the sidebar id, `folder:<id>` for a folder workspace. */
export async function resolveNotificationMuteKey(
  client: RuntimeClient,
  selector: string
): Promise<string> {
  const folderId = folderIdOfSelector(selector)
  if (folderId !== undefined) {
    return folderWorkspaceKey(folderId)
  }
  const shown = await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
    worktree: selector,
    matchFolderWorkspaces: true
  })
  return shown.result.worktree.id
}

/** Mutes or unmutes on the Orca this CLI talks to; refuses clearly on an Orca without the method. */
export async function setWorkspaceNotificationMuted(
  client: RuntimeClient,
  worktreeId: string,
  muted: boolean
): Promise<void> {
  try {
    await client.call(MUTE_METHOD, { worktreeId, muted })
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca cannot mute workspace notifications from the CLI. Update Orca, or use Mute Notifications in the workspace menu.'
      )
    }
    throw error
  }
}

/** `worktree set`'s mute, first so an older Orca refuses before any metadata changes. True once
 *  nothing else is left to set and the workspace was printed. */
export async function applyWorktreeSetMute(
  client: RuntimeClient,
  flags: Map<string, string | boolean>,
  worktree: string,
  json: boolean
): Promise<boolean> {
  const muted = getNotificationMuteFlag(flags)
  if (muted === undefined) {
    return false
  }
  await setWorkspaceNotificationMuted(
    client,
    await resolveNotificationMuteKey(client, worktree),
    muted
  )
  if (hasWorktreeSetChanges(flags)) {
    return false
  }
  const shown = await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
    worktree,
    matchFolderWorkspaces: true
  })
  printResult(await annotateShown(client, shown), json, formatWorktreeShow)
  return true
}

/** After a create: reports failure as a warning, never throws, since a retry would create or launch twice. */
export async function muteCreatedWorkspace(
  client: RuntimeClient,
  worktreeId: string | undefined,
  flags: Map<string, string | boolean>
): Promise<{ notificationsMuted?: boolean }> {
  if (flags.get('mute-notifications') !== true) {
    return {}
  }
  if (!worktreeId) {
    console.error('warning: notifications not muted: Orca did not name the new workspace.')
    return { notificationsMuted: false }
  }
  try {
    await setWorkspaceNotificationMuted(client, worktreeId, true)
    return { notificationsMuted: true }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    console.error(
      `warning: notifications not muted: ${reason} The workspace was created; do not retry the create.`
    )
    return { notificationsMuted: false }
  }
}
