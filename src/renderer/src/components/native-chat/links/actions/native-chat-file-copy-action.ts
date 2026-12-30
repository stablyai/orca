import { toast } from 'sonner'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import {
  getLocalPathOpenOwnerForRoute,
  isLocalPathOpenBlocked
} from '@/lib/files/os-open/local-path-open-guard'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import {
  getTerminalFileContext,
  shouldOpenTerminalFileWithSystemDefault
} from '@/components/terminal-pane/host-files/terminal-file-path-mapping'
import type {
  FileLinkActions,
  TerminalFileLinkActionDeps
} from '@/components/terminal-pane/links/files/terminal-file-link-actions'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import type { LinkAction } from '@/components/link-actions/link-action-request'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

/** Chat's own local-only Copy File row; remote, web, workspace roots and directory hints get nothing. */
export function buildNativeChatFileCopyAction(
  actions: FileLinkActions,
  deps: TerminalFileLinkActionDeps,
  sourceOwner: HttpLinkSourceOwner,
  isDirectoryHint: boolean,
  t: Translate = translate
): LinkAction | null {
  if (actions.kind !== 'file' || isDirectoryHint || isPairedWebClientWindow()) {
    return null
  }
  const fileContext = getTerminalFileContext(
    deps.worktreeId,
    deps.worktreePath,
    deps.runtimeEnvironmentId
  )
  const revealOwner = getLocalPathOpenOwnerForRoute({
    runtimeEnvironmentId: deps.runtimeEnvironmentId
  })
  if (
    !shouldOpenTerminalFileWithSystemDefault(fileContext) ||
    sourceOwner.kind !== 'local' ||
    isLocalPathOpenBlocked(revealOwner)
  ) {
    return null
  }
  const mappedPath = actions.destination
  const label = t('components.native-chat.fileLink.copyFile', 'Copy File')
  const failureMessage = (): string =>
    translate(
      'components.native-chat.fileLink.copyFileFailed',
      'Could not copy the file to the clipboard'
    )
  const missingMessage = (): string =>
    translate('components.native-chat.fileLink.copyFileMissing', 'The file no longer exists')
  const directoryMessage = (): string =>
    translate(
      'components.native-chat.fileLink.copyFileDirectory',
      'Only files can be copied to the clipboard'
    )
  const unreadableMessage = (): string =>
    translate('components.native-chat.fileLink.copyFileUnreadable', 'The file cannot be read')

  return {
    label,
    precheck: async () => {
      try {
        return (
          await window.api.ui.writeClipboardFile({
            filePath: mappedPath,
            fileOnly: true,
            checkOnly: true
          })
        ).ok
      } catch {
        return false
      }
    },
    run: async () => {
      try {
        const result = await window.api.ui.writeClipboardFile({
          filePath: mappedPath,
          fileOnly: true
        })
        if (result.ok) {
          toast.success(translate('components.native-chat.fileLink.copyFileCopied', 'File copied'))
          return
        }
        toast.error(
          result.reason === 'not-found'
            ? missingMessage()
            : result.reason === 'not-a-file'
              ? directoryMessage()
              : result.reason === 'not-readable' || result.reason === 'access-denied'
                ? unreadableMessage()
                : failureMessage()
        )
      } catch (error) {
        toast.error(extractIpcErrorMessage(error, failureMessage()))
      }
    }
  }
}
