import { ArrowDown, ArrowUp, Columns2, FileText, Rows2, type LucideIcon } from 'lucide-react'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useShortcutKeyDetails } from '@/lib/keyboard/useShortcutLabel'
import { useDiffNavigation } from '../../diff/review/diff-navigation-context'
import { EditorHeaderIconButton } from './EditorHeaderIconButton'

export function OpenDiffTargetButton({
  canOpen,
  isMarkdown,
  onOpen
}: {
  canOpen: boolean
  isMarkdown: boolean
  onOpen: (preferredMarkdownViewMode?: 'rich') => void
}): React.JSX.Element {
  const t = useTranslate()
  const openTooltip = isMarkdown
    ? t(
        'auto.components.editor.EditorPanelHeader.f0fd4174b5',
        'Open file tab to use rich markdown editing'
      )
    : t('auto.components.editor.EditorPanelHeader.9b80bbe1de', 'Open file tab')
  return (
    <TooltipProvider>
      <EditorHeaderIconButton
        label={t('auto.components.editor.EditorPanelHeader.a10d9b8337', 'Open file')}
        tooltip={
          canOpen
            ? openTooltip
            : t(
                'auto.components.editor.EditorPanelHeader.c98ce191da',
                'This diff has no modified-side file to open'
              )
        }
        icon={FileText}
        onClick={() => onOpen(isMarkdown ? 'rich' : undefined)}
        disabled={!canOpen}
      />
    </TooltipProvider>
  )
}

function DiffChangeButton({
  label,
  shortcutAction,
  icon,
  onClick,
  disabled
}: {
  label: string
  shortcutAction: 'editor.previousChange' | 'editor.nextChange'
  icon: LucideIcon
  onClick: () => void
  disabled: boolean
}): React.JSX.Element {
  const shortcut = useShortcutKeyDetails(shortcutAction)
  return (
    <EditorHeaderIconButton
      label={label}
      tooltip={
        <>
          {label}
          {shortcut.keys.length > 0 && (
            <ShortcutKeyCombo
              keys={shortcut.keys}
              doubleTap={shortcut.doubleTap}
              className="ml-1.5"
            />
          )}
        </>
      }
      icon={icon}
      onClick={onClick}
      disabled={disabled}
    />
  )
}

export function DiffHeaderControls({
  sideBySide,
  onToggleSideBySide,
  showSideBySideToggle = true,
  canNavigate
}: {
  sideBySide: boolean
  onToggleSideBySide: () => void
  /** The toggle only applies to real diff surfaces; change arrows can also cross files. */
  showSideBySideToggle?: boolean
  /** Defaults to having changes in the current file. */
  canNavigate?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { changeCount, goToPreviousDiff, goToNextDiff } = useDiffNavigation()
  const changeDisabled = !(canNavigate ?? changeCount > 0)
  return (
    <TooltipProvider>
      {showSideBySideToggle && (
        <EditorHeaderIconButton
          label={
            sideBySide
              ? t('auto.components.editor.EditorPanelHeader.94756f08ba', 'Switch to inline diff')
              : t(
                  'auto.components.editor.EditorPanelHeader.e836faacfa',
                  'Switch to side-by-side diff'
                )
          }
          icon={sideBySide ? Rows2 : Columns2}
          onClick={onToggleSideBySide}
        />
      )}
      <DiffChangeButton
        label={t('auto.components.editor.EditorPanelHeader.2076ecfc9c', 'Previous change')}
        shortcutAction="editor.previousChange"
        icon={ArrowUp}
        onClick={goToPreviousDiff}
        disabled={changeDisabled}
      />
      <DiffChangeButton
        label={t('auto.components.editor.EditorPanelHeader.631dab0df3', 'Next change')}
        shortcutAction="editor.nextChange"
        icon={ArrowDown}
        onClick={goToNextDiff}
        disabled={changeDisabled}
      />
    </TooltipProvider>
  )
}
