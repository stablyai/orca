// An item's file link opens only inside its bot's folder: a bot wrote the path, so unlike a chat
// link a click is no grant to read elsewhere. HTML opens rendered in the sandboxed document
// preview (falling back to the editor where preview is unavailable), never a file:// browser tab
// or external app.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { isUncHostAccessCancelledError } from '../../../../../shared/file-access/local-file-access'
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
import { isHtmlFilePath } from '@/components/terminal-pane/links/files/local-html-file-destinations'
import { openFileInBrowserTab } from '@/lib/browser/documents/file-preview'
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

export type BotItemFileContext = {
  fileLinkContext: NativeChatFileLinkContext
  runtimeContext: RuntimeFileOperationArgs
}

function refuse(path: string): void {
  toast.error(
    translate('bots.items.link.fileOutside', "{{path}} isn't in this bot's folder", { path })
  )
}

function resolveBotItemFileTarget(path: string, context: BotItemFileContext) {
  const { worktreeId, worktreePath } = context.fileLinkContext
  const href = createNativeChatFileHref(path, 'literal')
  const t = resolveNativeChatFileLink(href, context.fileLinkContext)
  if (!t) {
    return null
  }
  const abs = t.absolutePath
  if (isPathInsideWorktree(abs, worktreePath)) {
    return { filePath: abs, worktreeId, worktreePath }
  }
  if (!/^(?:[a-zA-Z]:[\\/]|[/\\])/.test(path)) {
    return null
  }
  const hostId = getRuntimeTargetHostId(context.runtimeContext.target)
  const ids = new Set(readHostBots(hostId).map((e) => e.folderWorkspaceId))
  const f = selectFolderWorkspaces(useAppStore.getState()).find(
    (e) =>
      !e.connectionId &&
      getRepoExecutionHostId(e) === hostId &&
      ids.has(e.id) &&
      isPathInsideWorktree(abs, e.folderPath)
  )
  return f
    ? { filePath: abs, worktreeId: folderWorkspaceKey(f.id), worktreePath: f.folderPath }
    : null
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
    worktreeId === context.runtimeContext.worktreeId
      ? context.runtimeContext
      : { ...context.runtimeContext, worktreeId, worktreePath }
  const isCurrent = beginLinkOpenRequest()
  let stat: Awaited<ReturnType<typeof statUserOpenedPath>>
  try {
    // The chat opener's own check: a symlink in the folder that resolves out of it escapes.
    stat = await statUserOpenedPath(runtimeContext, filePath)
  } catch (error) {
    if (isUncHostAccessCancelledError(error)) {
      return
    }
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
  activateAndRevealWorkspace(worktreeId, { providesInitialSurface: true })
  if (isHtmlFilePath(filePath)) {
    const plan = openFileInBrowserTab({ filePath, worktreeId, sandboxed: true })
    if (plan.status !== 'unsupported') {
      return
    }
  }
  const runtimeEnvironmentId = runtimeTargetEnvironmentId(runtimeContext.target)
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
