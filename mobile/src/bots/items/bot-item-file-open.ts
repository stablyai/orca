import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { workspaceRouteParams } from '../../navigation/workspace-execution-host'
import { isChatAttachmentStorePath } from '../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import {
  navigateToMobileFilePreview,
  type MobileFilePreviewRouter
} from '../../files/preview/mobile-file-preview-navigation'
import type { MobileFilePreviewRpcSender } from '../../files/preview/mobile-file-preview-operations'
import type { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  normalizeFilePath,
  splitFilePathLineSuffix
} from '../../components/markdown/links/markdown-file-path-detection'
import { displayNameFromPreviewPath } from '../../files/preview/mobile-file-preview-route'
import {
  isRuntimePathAbsolute,
  isWindowsAbsolutePathLike
} from '../../../../src/shared/file-access/cross-platform-path'
import type { Bot } from '../../../../src/shared/bot-types'
import { resolveMobileMarkdownHostFileLink } from '../../files/markdown/mobile-markdown-host-file-link'
import { readListedHostBots } from '../core/host-bot-store'
import { botHomeWorktreeId, hostBotsKey } from '../core/host-bots-read'
import { resolveBotFolderFile } from './bot-item-file-resolve'

// Only the latest tap's host answer opens or toasts, so a second tap while one is out doesn't stack previews.
let latestTap = 0

export type OpenBotItemFileOptions = {
  /** Owner item comments and description can open host files outside bot folders; Links chips and shared-bot teammates keep this false. */
  allowHostFiles?: boolean
  /** True only for committed comment attachment cards; markdown links and Links chips cannot take the attachment-store route. */
  attachment?: boolean
}

export type BotItemFileOpener = (path: string, options?: OpenBotItemFileOptions) => void

export type BotPanelOpenFile = (
  path: string,
  showToast: (message: string) => void,
  current: () => boolean,
  options?: OpenBotItemFileOptions
) => void

/** Opens a file an item links or a comment attaches, from the bot's home (`worktreeId`); Links
 *  chips and shared-bot teammates stay confined to bot folders, while owner item comments can also
 *  open host files via the existing `terminalArtifact` preview flow. */
export function openBotItemFile(
  input: {
    path: string
    router: MobileFilePreviewRouter
    /** Asks the host where an absolute link lands; null while offline. */
    client: MobileFilePreviewRpcSender | null
    hostId: string
    executionHost?: ExecutionHostId
    worktreeId: string
    t: ReturnType<typeof useMobileTranslation>
    toast: (message: string) => void
    /** Closes a sheet once the preview is up; a page stays under it, for Back. */
    onRequestClose?: () => void
    /** Whether the item is still in front when the host answers an absolute link. */
    current: () => boolean
    /** Present for a shared-bot teammate: enforces bot-folder confinement even if `allowHostFiles` is set. */
    shareViewer?: Bot['shareViewer']
  } & OpenBotItemFileOptions
): void {
  const { path, router, client, hostId, executionHost, worktreeId, t, toast, onRequestClose } =
    input
  const allowHostFiles = input.allowHostFiles === true && !input.shareViewer
  const confinedParams = input.shareViewer ? { confined: '1' as const } : {}
  const tap = ++latestTap
  const relayed =
    executionHost && executionHost !== LOCAL_EXECUTION_HOST_ID ? executionHost : undefined
  // Only actual attachment cards open from the bot host's attachment store; markdown links and chips stay subject to folder checks.
  if (input.attachment === true && isChatAttachmentStorePath(path)) {
    navigateToMobileFilePreview(
      router,
      {
        hostId,
        ...workspaceRouteParams(relayed),
        worktreeId,
        source: 'chatAttachment',
        absolutePath: path,
        ...confinedParams
      },
      { embedded: true, onRequestClose }
    )
    return
  }
  // `notes.md:12` opens notes.md at line 12; `file:///` URIs decode once while preserving encoded colons.
  const parsedPath = splitFilePathLineSuffix(path)
  const { path: filePath, line, column } = parsedPath
  const displayPath = line === null || /^file:\//i.test(path) ? filePath : path
  const openInFolder = (folderWorktreeId: string, relativePath: string): void =>
    navigateToMobileFilePreview(
      router,
      {
        hostId,
        ...workspaceRouteParams(relayed),
        worktreeId: folderWorktreeId,
        relativePath,
        name: displayNameFromPreviewPath(relativePath),
        ...confinedParams,
        ...(line !== null ? { line: String(line) } : {}),
        ...(column !== null ? { column: String(column) } : {})
      },
      { embedded: true, onRequestClose }
    )
  if (isBotFolderPath(filePath)) {
    openInFolder(worktreeId, normalizeFilePath(filePath))
    return
  }
  if (allowHostFiles) {
    if (!client) {
      toast(t('common.loadError.unreachable', "Couldn't reach your computer. Try again."))
      return
    }
    void resolveMobileMarkdownHostFileLink(
      client,
      {
        hostId,
        ...workspaceRouteParams(relayed),
        worktreeId,
        source: 'worktree'
      },
      parsedPath
    ).then(
      (result) => {
        if (tap !== latestTap || !input.current()) {
          return
        }
        if (result.ok) {
          navigateToMobileFilePreview(router, result.href.params, {
            embedded: true,
            onRequestClose
          })
        } else {
          toast(result.message)
        }
      },
      () => {
        if (tap === latestTap && input.current()) {
          toast(
            t('files.markdownFileLink.openFailed', "Couldn't open {{path}}", { path: displayPath })
          )
        }
      }
    )
    return
  }
  const refuse = (): void =>
    toast(
      t('bots.items.link.fileOutside', "{{path}} isn't in this bot's folder", {
        path: displayPath
      })
    )
  if (!isRuntimePathAbsolute(filePath) && !isWindowsAbsolutePathLike(filePath)) {
    refuse()
    return
  }
  if (!client) {
    toast(t('common.loadError.unreachable', "Couldn't reach your computer. Try again."))
    return
  }
  // As on the desktop, an absolute path opens inside this bot's folder or, for a reassigned item, another bot's on the host.
  const botFolders = new Set([
    worktreeId,
    ...readListedHostBots(hostBotsKey(hostId, executionHost)).map(botHomeWorktreeId)
  ])
  void resolveBotFolderFile(client, worktreeId, filePath, botFolders).then((found) => {
    if (tap !== latestTap || !input.current()) {
      return
    }
    if (found.kind === 'file') {
      openInFolder(found.worktreeId, found.relativePath)
    } else if (found.kind === 'outside') {
      refuse()
    } else if (found.kind === 'otherWorkspace') {
      toast(
        t(
          'bots.items.link.fileInOtherWorkspace',
          "{{path}} isn't in this bot's folder. Open it from its workspace's Files.",
          { path: displayPath }
        )
      )
    } else if (found.kind === 'missing') {
      toast(
        t('files.markdownFileLink.notFound', 'File not found on host: {{path}}', {
          path: displayPath
        })
      )
    } else if (found.kind === 'directory') {
      toast(
        t('files.markdownFileLink.directory', 'Cannot open directory: {{path}}', {
          path: displayPath
        })
      )
    } else {
      toast(t('files.markdownFileLink.openFailed', "Couldn't open {{path}}", { path: displayPath }))
    }
  })
}

/** A link to a file in the bot's folder: relative (no root, drive or UNC), never climbing out of it. */
function isBotFolderPath(path: string): boolean {
  return (
    !/^[\\/~]/.test(path) && !isWindowsAbsolutePathLike(path) && !path.split(/[\\/]/).includes('..')
  )
}
