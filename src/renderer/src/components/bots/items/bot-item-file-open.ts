// An item's file link opens in Orca's editor, only inside its bot's folder: a bot wrote the path, so
// unlike a chat link a click is no grant to read elsewhere. Never a browser or another app, even for HTML.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  getRuntimeTargetHostId,
  runtimeTargetEnvironmentId
} from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { isMissingRuntimePathError } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { openLinkedFileInEditor } from '@/components/terminal-pane/links/files/terminal-file-link-editor-open'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  isPathInsideWorktree,
  toWorktreeRelativePath
} from '../../../../../shared/terminal/links/terminal-links'
import { createNativeChatFileHref } from '../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { resolveNativeChatFileLink } from '../../native-chat/links/actions/native-chat-file-link'
import type { NativeChatFileLinkContext } from '../../native-chat/links/actions/native-chat-file-link-context'
import {
  showFileLinkNotFoundToast,
  showFileLinkUnverifiableToast
} from '../../native-chat/links/actions/native-chat-file-link-toasts'

export type BotItemFileFolder = { worktreeId: string; worktreePath: string }

export type BotItemFileContext = {
  fileLinkContext: NativeChatFileLinkContext
  runtimeContext: RuntimeFileOperationArgs
  extraFolders?: readonly BotItemFileFolder[]
}

function resolveBotItemFileTarget(
  path: string,
  context: BotItemFileContext
): (BotItemFileFolder & { filePath: string }) | null {
  const { worktreeId, worktreePath } = context.fileLinkContext
  const target = resolveNativeChatFileLink(
    createNativeChatFileHref(path, 'literal'),
    context.fileLinkContext
  )
  if (!target) {
    return null
  }
  if (isPathInsideWorktree(target.absolutePath, worktreePath)) {
    return { filePath: target.absolutePath, worktreeId, worktreePath }
  }
  if (!/^(?:[a-zA-Z]:[\\/]|[/\\])/.test(path)) {
    return null
  }
  const hostId = getRuntimeTargetHostId(context.runtimeContext.target)
  const extras =
    context.extraFolders ??
    (() => {
      const ids = new Set(readHostBots(hostId).map((e) => e.folderWorkspaceId))
      return ids.size === 0
        ? []
        : selectFolderWorkspaces(useAppStore.getState())
            .filter((f) => !f.connectionId && getRepoExecutionHostId(f) === hostId && ids.has(f.id))
            .map((f) => ({ worktreeId: folderWorkspaceKey(f.id), worktreePath: f.folderPath }))
    })()
  const match = extras.find((f) => isPathInsideWorktree(target.absolutePath, f.worktreePath))
  return match ? { filePath: target.absolutePath, ...match } : null
}

function refuse(path: string): void {
  toast.error(
    translate('bots.items.link.fileOutside', "{{path}} isn't in this bot's folder", { path })
  )
}

/** The path, resolved in the bot's folder (or a same-host bot folder for reassigned absolute links). */
export function botItemFilePath(path: string, context: BotItemFileContext): string | null {
  return resolveBotItemFileTarget(path, context)?.filePath ?? null
}

export async function openBotItemFile(path: string, context: BotItemFileContext): Promise<void> {
  const resolved = resolveBotItemFileTarget(path, context)
  if (!resolved) {
    refuse(path)
    return
  }
  const { filePath, worktreeId, worktreePath } = resolved
  const runtimeContext =
    worktreeId === context.runtimeContext.worktreeId &&
    worktreePath === context.runtimeContext.worktreePath
      ? context.runtimeContext
      : { ...context.runtimeContext, worktreeId, worktreePath }
  const isCurrent = beginLinkOpenRequest()
  let stat: Awaited<ReturnType<typeof statUserOpenedPath>>
  try {
    // The chat opener's own check: a symlink in the folder that resolves out of it escapes.
    stat = await statUserOpenedPath(runtimeContext, filePath)
  } catch (error) {
    if (isCurrent()) {
      if (isMissingRuntimePathError(error)) {
        showFileLinkNotFoundToast(path)
      } else {
        showFileLinkUnverifiableToast(path, error)
      }
    }
    return
  }
  if (!isCurrent()) {
    return
  }
  if (stat.escapesWorktree) {
    refuse(path)
    return
  }
  if (stat.isDirectory) {
    toast.error(translate('bots.items.link.fileIsFolder', '{{path}} is a folder', { path }))
    return
  }
  const runtimeEnvironmentId = runtimeTargetEnvironmentId(runtimeContext.target)
  activateAndRevealWorkspace(worktreeId, { providesInitialSurface: true })
  openLinkedFileInEditor(
    {
      filePath,
      relativePath: toWorktreeRelativePath(filePath, worktreePath) || filePath,
      worktreeId,
      runtimeEnvironmentId
    },
    null,
    { line: null, column: null },
    isCurrent
  )
}
