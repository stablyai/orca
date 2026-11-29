import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import type { Bot } from '../../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

import type {
  FolderWorkspacePathStatus,
  FolderWorkspacePathStatusReason
} from '../../../../../shared/folder-workspaces/folder-workspace-path-status'
import { isHandledWireDiscriminant } from '../../../../../shared/rpc-contract/handled-wire-discriminant'

// Guard unknown RPC reasons at runtime; union-keyed records make newly known reasons fail typecheck here and in both switches.
const HANDLED_PATH_STATUS_REASONS: Record<FolderWorkspacePathStatusReason, true> = {
  missing: true,
  'not-directory': true,
  unavailable: true,
  'ambiguous-connection': true
}

// An absent reason is a handled case in both switches; anything else off the wire is not.
function isHandledPathStatusReason(reason: unknown): boolean {
  return reason === undefined || isHandledWireDiscriminant(reason, HANDLED_PATH_STATUS_REASONS)
}

export function getFolderWorkspacePathStatusTitle(
  status: FolderWorkspacePathStatus | null | undefined,
  t: Translate = translate
): string | null {
  if (!status || status.exists) {
    return null
  }
  // Unknown wire values must not drop the marker and make a broken folder appear healthy.
  if (!isHandledPathStatusReason(status.reason)) {
    return t('auto.lib.folderWorkspacePathStatus.title.unrecognized', 'Folder is not usable')
  }
  switch (status.reason) {
    case 'missing':
      return t('auto.lib.folderWorkspacePathStatus.title.missing', 'Folder not found')
    case 'not-directory':
      return t('auto.lib.folderWorkspacePathStatus.title.notDirectory', 'Path is not a folder')
    case 'ambiguous-connection':
      return t(
        'auto.lib.folderWorkspacePathStatus.title.ambiguousConnection',
        'Cannot determine connection'
      )
    case undefined:
    case 'unavailable':
      return t('auto.lib.folderWorkspacePathStatus.title.unavailable', 'Cannot check folder')
  }
}

export function getFolderWorkspacePathStatusDescription(
  status: FolderWorkspacePathStatus | null | undefined,
  t: Translate = translate
): string | null {
  if (!status || status.exists) {
    return null
  }
  if (!isHandledPathStatusReason(status.reason)) {
    return t(
      'auto.lib.folderWorkspacePathStatus.description.unrecognized',
      'Orca cannot use {{path}}, and this version does not recognize the reason. Update Orca to see the details.',
      { path: status.path }
    )
  }
  switch (status.reason) {
    case 'missing':
      return t(
        'auto.lib.folderWorkspacePathStatus.description.missing',
        'Orca cannot find {{path}}. Remove and re-import this folder workspace.',
        { path: status.path }
      )
    case 'not-directory':
      return t(
        'auto.lib.folderWorkspacePathStatus.description.notDirectory',
        '{{path}} exists, but it is not a folder.',
        { path: status.path }
      )
    case 'ambiguous-connection':
      return t(
        'auto.lib.folderWorkspacePathStatus.description.ambiguousConnection',
        'Orca cannot tell which SSH connection owns this folder scope.'
      )
    case undefined:
    case 'unavailable':
      return t(
        'auto.lib.folderWorkspacePathStatus.description.unavailable',
        'Orca cannot verify this folder right now. Check the runtime or SSH connection and try again.'
      )
  }
}

// IPC wrappers precede the code; ambiguous-connection errors can omit the path.
const FOLDER_WORKSPACE_PATH_ERROR_PATTERN =
  /^([ \t]*(?:Error invoking remote method '[^'\r\n]+': )?(?:Error: )*)folder_workspace_(path_missing|path_not_directory|connection_ambiguous|path_unavailable)(?::([\s\S]*))?$/

export function isFolderWorkspacePathError(message: string): boolean {
  return FOLDER_WORKSPACE_PATH_ERROR_PATTERN.test(message)
}

/** Maps a main-process folder path error code to user-facing copy, or null for anything else. */
export function getFolderWorkspacePathErrorCopy(message: string): {
  title: string
  description: string
} | null {
  const match = FOLDER_WORKSPACE_PATH_ERROR_PATTERN.exec(message)
  if (!match) {
    return null
  }
  const [, , code, path = ''] = match
  switch (code) {
    case 'path_missing':
      return {
        title: translate(
          'auto.lib.folderWorkspacePathStatus.createError.title.missing',
          'Folder not found'
        ),
        description: translate(
          'auto.lib.folderWorkspacePathStatus.createError.description.missing',
          'Orca cannot find {{path}}. Remove and re-import the folder.',
          { path }
        )
      }
    case 'path_not_directory':
      return {
        title: translate(
          'auto.lib.folderWorkspacePathStatus.createError.title.notDirectory',
          'Path is not a folder'
        ),
        description: translate(
          'auto.lib.folderWorkspacePathStatus.createError.description.notDirectory',
          '{{path}} exists, but it is not a folder.',
          { path }
        )
      }
    case 'connection_ambiguous':
      return {
        title: translate(
          'auto.lib.folderWorkspacePathStatus.createError.title.ambiguousConnection',
          'Cannot determine connection'
        ),
        description: translate(
          'auto.lib.folderWorkspacePathStatus.createError.description.ambiguousConnection',
          'Orca cannot tell which SSH connection owns this folder scope.'
        )
      }
    default:
      return {
        title: translate(
          'auto.lib.folderWorkspacePathStatus.createError.title.unavailable',
          'Cannot check folder'
        ),
        description: translate(
          'auto.lib.folderWorkspacePathStatus.createError.description.unavailable',
          'Orca cannot verify this folder right now. Check the runtime or SSH connection and try again.'
        )
      }
  }
}

export function humanizeFolderWorkspacePathError(message: string): string {
  const copy = getFolderWorkspacePathErrorCopy(message)
  return copy
    ? message.replace(FOLDER_WORKSPACE_PATH_ERROR_PATTERN, (_match, prefix: string) =>
        prefix.concat(copy.description)
      )
    : message
}

// Why: a moved or deleted folder is the user's to fix, so it gets actionable copy, not an issue link.
export function humanizeFolderWorkspacePathErrors(error: string): string {
  return error.split('\n').map(humanizeFolderWorkspacePathError).join('\n')
}

export function formatFolderWorkspaceCreateError(error: unknown): {
  title: string
  description: string
} {
  const message = error instanceof Error ? error.message : String(error)
  return (
    getFolderWorkspacePathErrorCopy(message) ?? {
      title: translate(
        'auto.lib.folderWorkspacePathStatus.createError.title.generic',
        'Failed to create folder workspace'
      ),
      description: message
    }
  )
}

/** The bot whose Home this folder workspace is; with bots off a Home is a plain folder. */
function botOfBlockedHome(folderWorkspaceId: string, executionHostId: ExecutionHostId): Bot | null {
  if (!selectBotsEnabled(useAppStore.getState())) {
    return null
  }
  return (
    readBots().find(
      (bot) => bot.folderWorkspaceId === folderWorkspaceId && bot.hostId === executionHostId
    ) ?? null
  )
}

/** A bot's Home is not a workspace the user imported, so its notice leaves out the folder path and
 *  the re-import advice: one short line the toast fits without wrapping. */
function botHomePathStatusCopy(status: FolderWorkspacePathStatus | null | undefined): {
  title: string
  description: string
} {
  // No bot name: the user just picked that bot, and a long name would wrap the title.
  const title = translate('bots.homePathBlocked.title', "Couldn't open Home")
  const reason = status && isHandledPathStatusReason(status.reason) ? status.reason : null
  switch (reason) {
    case 'missing':
      return {
        title,
        description: translate('bots.homePathBlocked.missing', 'Its folder was moved or deleted.')
      }
    case 'not-directory':
      return {
        title,
        description: translate(
          'bots.homePathBlocked.notDirectory',
          'Its folder path no longer points to a folder.'
        )
      }
    default:
      return {
        title,
        description: translate(
          'bots.homePathBlocked.unavailable',
          "Orca can't check its folder right now."
        )
      }
  }
}

/** `executionHostId`: the host the folder lives on; absent means this computer, as everywhere else. */
export function notifyBlockedFolderWorkspacePath(
  status: FolderWorkspacePathStatus | null | undefined,
  folderWorkspace: { id: string; folderPath: string },
  executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): void {
  const bot = botOfBlockedHome(folderWorkspace.id, executionHostId)
  const copy = bot
    ? botHomePathStatusCopy(status)
    : {
        title:
          getFolderWorkspacePathStatusTitle(status) ??
          translate(
            'auto.lib.worktree.activation.cannotOpenFolderWorkspace',
            'Cannot open folder workspace'
          ),
        description: getFolderWorkspacePathStatusDescription(status) ?? folderWorkspace.folderPath
      }
  // Why a stable id: every open of the same blocked folder (a Home tab and its chat, a Retry) would
  // otherwise stack another copy of this notice behind the first.
  toast.error(copy.title, {
    id: `folder-path-blocked:${executionHostId}:${folderWorkspace.id}`,
    description: copy.description
  })
}
