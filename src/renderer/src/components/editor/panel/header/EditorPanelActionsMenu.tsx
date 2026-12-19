import { useContext, useRef } from 'react'
import { FileDown, MoreHorizontal } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { EditableMonacoContext } from '../../monaco/editable-monaco-context'
import { appStoreActions } from '@/store/actions'

type EditorPanelActionsMenuProps = {
  fileLocationActions?: React.ReactNode
  /** Reload from Disk, in its own group after the file-location items. */
  reloadAction?: React.ReactNode
  isDiffSurface: boolean
  /** Diff-only wrap preference; ignored for normal file tabs. */
  diffWordWrap: boolean
  /** Diff-only whitespace preference; ignored for normal file tabs. */
  diffShowWhitespace: boolean
  editorWordWrap: boolean
  canToggleEditorMinimap: boolean
  editorMinimapEnabled: boolean
  shouldShowMarkdownExportAction: boolean
  canExportMarkdownToPdf: boolean
  canShowMarkdownFrontmatterToggle: boolean
  markdownFrontmatterVisible: boolean
  onToggleDiffWordWrap: () => void
  onToggleDiffWhitespace: () => void
  onToggleEditorWordWrap: () => void
  onToggleEditorMinimap: () => void
  onToggleMarkdownFrontmatter: () => void
  onExportMarkdownToPdf: () => void
}

export function EditorPanelActionsMenu({
  fileLocationActions,
  reloadAction,
  isDiffSurface,
  diffWordWrap,
  diffShowWhitespace,
  editorWordWrap,
  canToggleEditorMinimap,
  editorMinimapEnabled,
  shouldShowMarkdownExportAction,
  canExportMarkdownToPdf,
  canShowMarkdownFrontmatterToggle,
  markdownFrontmatterVisible,
  onToggleDiffWordWrap,
  onToggleDiffWhitespace,
  onToggleEditorWordWrap,
  onToggleEditorMinimap,
  onToggleMarkdownFrontmatter,
  onExportMarkdownToPdf
}: EditorPanelActionsMenuProps): React.JSX.Element {
  const t = useTranslate()
  const editor = useContext(EditableMonacoContext)?.editor
  const restoreEditorFocus = useRef(false)
  const vimEnabled = useAppStoreKey('settings', (settings) => settings?.editorKeybindings === 'vim')
  const updateSettings = appStoreActions.updateSettings
  const wordWrapChecked = isDiffSurface ? diffWordWrap : editorWordWrap
  const onToggleWordWrap = isDiffSurface ? onToggleDiffWordWrap : onToggleEditorWordWrap
  const menuLabel = fileLocationActions
    ? t('auto.components.editor.EditorPanelActionsMenu.fileActions', 'File actions')
    : t('auto.components.editor.EditorPanelMarkdownActionsMenu.561251019a', 'More actions')

  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={menuLabel}
              data-editor-actions-trigger
            >
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {menuLabel}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="end"
        sideOffset={4}
        onCloseAutoFocus={(event) => {
          if (!event.defaultPrevented && restoreEditorFocus.current && editor) {
            event.preventDefault()
            editor.focus()
          }
          restoreEditorFocus.current = false
        }}
      >
        {fileLocationActions ? (
          <>
            {fileLocationActions}
            <DropdownMenuSeparator />
          </>
        ) : null}
        {reloadAction ? (
          <>
            {reloadAction}
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuCheckboxItem checked={wordWrapChecked} onCheckedChange={onToggleWordWrap}>
          {t('auto.components.editor.EditorPanelMarkdownActionsMenu.1eef809708', 'Word Wrap')}
        </DropdownMenuCheckboxItem>
        {canToggleEditorMinimap ? (
          <DropdownMenuCheckboxItem
            checked={editorMinimapEnabled}
            onCheckedChange={onToggleEditorMinimap}
          >
            {t('auto.components.settings.GeneralEditorSettingsSection.6690b1ffb9', 'Minimap')}
          </DropdownMenuCheckboxItem>
        ) : null}
        {editor && (
          <DropdownMenuCheckboxItem
            checked={vimEnabled}
            onCheckedChange={(checked) => {
              restoreEditorFocus.current = true
              void updateSettings({ editorKeybindings: checked ? 'vim' : 'default' })
            }}
          >
            {t('settings.editorKeybindings.vimMode', 'Vim mode')}
          </DropdownMenuCheckboxItem>
        )}
        {isDiffSurface ? (
          <DropdownMenuCheckboxItem
            checked={diffShowWhitespace}
            onCheckedChange={onToggleDiffWhitespace}
          >
            {t(
              'auto.components.editor.EditorPanelMarkdownActionsMenu.4dedd55efa',
              'Show Whitespace'
            )}
          </DropdownMenuCheckboxItem>
        ) : null}
        {canShowMarkdownFrontmatterToggle ? (
          <DropdownMenuCheckboxItem
            checked={markdownFrontmatterVisible}
            onCheckedChange={onToggleMarkdownFrontmatter}
          >
            {t('auto.components.editor.EditorContent.e4b074749d', 'Front Matter')}
          </DropdownMenuCheckboxItem>
        ) : null}
        {shouldShowMarkdownExportAction ? <DropdownMenuSeparator /> : null}
        {shouldShowMarkdownExportAction ? (
          <DropdownMenuItem
            // Source/Monaco fallbacks have no rendered document DOM to export.
            disabled={!canExportMarkdownToPdf}
            onSelect={onExportMarkdownToPdf}
          >
            <FileDown />
            {t('auto.components.editor.EditorPanelMarkdownActionsMenu.3e0ce48c24', 'Export as PDF')}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
