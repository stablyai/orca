import { Copy, Download, ExternalLink } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { LocalOnlyMenuHint } from '@/components/ui/local-only-menu-hint'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { isRevealOrEditorOpenBlocked } from '@/lib/files/os-open/local-path-open-guard'
import {
  getRevealInFileManagerLabel,
  getOpenFileRevealOwner,
  revealInFileManager
} from '@/lib/files/os-open/reveal-in-file-manager'
import { useTranslate } from '@/i18n/use-translate'

export function EditorFileLocationMenuItems({
  file,
  onDownload,
  onCopyPath
}: {
  file: OpenFile
  onDownload?: () => void
  onCopyPath: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const revealOwner = useAppStoreFields(workspaceOwnerKeys, (state) =>
    getOpenFileRevealOwner(state, file)
  )
  const revealBlocked = isRevealOrEditorOpenBlocked(revealOwner)

  return (
    <>
      {revealBlocked && onDownload ? (
        <DropdownMenuItem onSelect={onDownload}>
          <Download />
          {t('auto.components.right.sidebar.FileExplorerRow.c2112579f6', 'Download')}
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem
          disabled={revealBlocked}
          onSelect={() => void revealInFileManager(file.filePath, revealOwner)}
        >
          <ExternalLink />
          {getRevealInFileManagerLabel(t)}
          {revealBlocked ? <LocalOnlyMenuHint /> : null}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onSelect={onCopyPath}>
        <Copy />
        {t('auto.components.editor.EditorPanelHeader.7c08a1f990', 'Copy Path')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => void window.api.ui.writeClipboardText(file.relativePath)}>
        <Copy />
        {t('auto.components.editor.EditorPanelHeader.269ce4842b', 'Copy Relative Path')}
      </DropdownMenuItem>
    </>
  )
}
