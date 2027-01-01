import { Copy, ExternalLink, SquareArrowOutUpRight } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { LocalOnlyMenuHint } from '@/components/ui/local-only-menu-hint'
import { openDocPreviewExternally } from '@/components/browser-pane/workspace-doc/doc-preview-document-actions'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { isRevealOrEditorOpenBlocked } from '@/lib/files/os-open/local-path-open-guard'
import {
  getRevealInFileManagerLabel,
  getOpenFileRevealOwner,
  revealInFileManager
} from '@/lib/files/os-open/reveal-in-file-manager'
import { copyPathText } from '@/lib/clipboard/copy-path-text'
import { useTranslate } from '@/i18n/use-translate'
import {
  editorRelativePathForCopy,
  isVirtualEditorFile
} from '@/store/slices/editor/tabs/editor-tab-content-type'

export function EditorFileLocationMenuItems({
  file,
  onCopyPath
}: {
  file: OpenFile
  onCopyPath: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const revealOwner = useAppStore((state) => getOpenFileRevealOwner(state, file))
  const revealBlocked = isRevealOrEditorOpenBlocked(revealOwner)
  // Virtual tabs, untitled buffers and combined-diff/conflict-review roots have no file to hand to the OS.
  const canOpenWithDefaultApp =
    !file.isUntitled &&
    !isVirtualEditorFile(file) &&
    editorRelativePathForCopy(file) !== '.' &&
    !isPairedWebClientWindow()

  return (
    <>
      {canOpenWithDefaultApp ? (
        <DropdownMenuItem
          onSelect={() =>
            openDocPreviewExternally({
              filePath: file.filePath,
              relativePath: file.relativePath,
              worktreeId: file.worktreeId,
              runtimeEnvironmentId: file.runtimeEnvironmentId ?? null,
              externalSshTargetId: file.externalSshTargetId ?? null
            })
          }
        >
          <SquareArrowOutUpRight />
          {t('auto.components.editor.BinaryFileDefaultAppButton.open', 'Open with default app')}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem
        disabled={revealBlocked}
        onSelect={() => void revealInFileManager(file.filePath, revealOwner)}
      >
        <ExternalLink />
        {getRevealInFileManagerLabel(t)}
        {revealBlocked ? <LocalOnlyMenuHint /> : null}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={onCopyPath}>
        <Copy />
        {t('auto.components.editor.EditorPanelHeader.7c08a1f990', 'Copy Path')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => void copyPathText(editorRelativePathForCopy(file))}>
        <Copy />
        {t('auto.components.editor.EditorPanelHeader.269ce4842b', 'Copy Relative Path')}
      </DropdownMenuItem>
    </>
  )
}
