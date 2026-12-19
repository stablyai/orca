import { Copy, ExternalLink } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuShortcut } from '@/components/ui/dropdown-menu'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { LocalOnlyMenuHint } from '@/components/ui/local-only-menu-hint'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { isRevealOrEditorOpenBlocked } from '@/lib/files/os-open/local-path-open-guard'
import {
  getRevealInFileManagerLabel,
  getOpenFileRevealOwner,
  revealInFileManager
} from '@/lib/files/os-open/reveal-in-file-manager'
import { useTranslate } from '@/i18n/use-translate'
import { getEditorCopyPathText } from '../use-editor-copy-path-shortcuts'

export function EditorFileLocationMenuItems({
  file,
  onCopyPath,
  onCopyRelativePath
}: {
  file: OpenFile
  onCopyPath: () => void
  onCopyRelativePath?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const copyPathShortcut = useOptionalShortcutLabel('editor.copyPath')
  const copyRelativePathShortcut = useOptionalShortcutLabel('editor.copyRelativePath')
  const canCopyPathWithShortcut = getEditorCopyPathText(file, 'path') !== null
  const canCopyRelativePathWithShortcut = getEditorCopyPathText(file, 'relativePath') !== null
  const revealOwner = useAppStore((state) => getOpenFileRevealOwner(state, file))
  const revealBlocked = isRevealOrEditorOpenBlocked(revealOwner)
  const handleCopyRelativePath =
    onCopyRelativePath ?? (() => void window.api.ui.writeClipboardText(file.relativePath))

  return (
    <>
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
        {canCopyPathWithShortcut && copyPathShortcut ? (
          <DropdownMenuShortcut>{copyPathShortcut}</DropdownMenuShortcut>
        ) : null}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={handleCopyRelativePath}>
        <Copy />
        {t('auto.components.editor.EditorPanelHeader.269ce4842b', 'Copy Relative Path')}
        {canCopyRelativePathWithShortcut && copyRelativePathShortcut ? (
          <DropdownMenuShortcut>{copyRelativePathShortcut}</DropdownMenuShortcut>
        ) : null}
      </DropdownMenuItem>
    </>
  )
}
