import type { LinkAction } from '@/components/link-actions/link-action-request'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { dirname, getRelativePathInsideRoot } from '@/lib/path'
import {
  parseWslUncPath,
  toWindowsWslPath,
  windowsDrivePathToLinux
} from '#shared/file-access/wsl-paths'

// A drive root, or a UNC share root such as a WSL distro, has no parent folder to copy.
const FILESYSTEM_ROOT = /^(?:[\\/]+|[A-Za-z]:[\\/]*|[\\/]{2}[^\\/]+(?:[\\/]+[^\\/]+)?[\\/]*)$/

function parentFolderPath(path: string): string | null {
  if (FILESYSTEM_ROOT.test(path)) {
    return null
  }
  const parent = dirname(path)
  // A bare "C:" means the drive's current folder, not its root.
  return /^[A-Za-z]:$/.test(parent) ? `${parent}${path[2]}` : parent
}

/** File links name `/mnt/c` in a WSL distro as `C:\`, but a workspace root can still be its UNC path. */
function windowsPathForm(path: string): string {
  const wsl = parseWslUncPath(path)
  return wsl ? toWindowsWslPath(wsl.linuxPath, wsl.distro) : path
}

function relativePathInWorktree(path: string, worktreePath: string): string | null {
  const relative = getRelativePathInsideRoot(windowsPathForm(path), windowsPathForm(worktreePath))
  if (relative !== null) {
    return relative
  }
  // A WSL root above the drive mounts, such as `/mnt`, has no drive form to compare.
  const wslRoot = parseWslUncPath(worktreePath)?.linuxPath
  const linuxPath = wslRoot ? windowsDrivePathToLinux(path) : null
  return wslRoot && linuxPath ? getRelativePathInsideRoot(linuxPath, wslRoot) : null
}

/** Copy rows for a chat file link, beside the full path the menus already copy. */
export function nativeChatFileCopyActions(
  path: string,
  worktreePath: string,
  t: Translate = translate
): LinkAction[] {
  const copyAction = (label: string, text: string): LinkAction => ({
    label,
    run: async () => {
      await copyClipboardText({
        text,
        successMessage: t(
          'auto.components.terminal.pane.TerminalLinkActionPopover.copied',
          'Copied'
        ),
        failureMessage: t('components.native-chat.composerWorkspace.copyFailed', 'Failed to copy')
      })
    }
  })
  const parent = parentFolderPath(path)
  const relative = relativePathInWorktree(path, worktreePath)
  return [
    ...(parent
      ? [
          copyAction(
            t('components.native-chat.fileLink.copyParentPath', 'Copy parent folder path'),
            parent
          )
        ]
      : []),
    ...(relative
      ? [
          copyAction(
            t(
              'auto.components.editor.HtmlDocPreview.copyDocumentRelativePathControl',
              'Copy relative path'
            ),
            relative
          )
        ]
      : [])
  ]
}
