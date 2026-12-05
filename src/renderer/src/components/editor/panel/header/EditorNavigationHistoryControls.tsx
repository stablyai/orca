import { ArrowLeft, ArrowRight } from 'lucide-react'
import { useAppStore } from '@/store'
import { canStepEditorNavigation } from '@/store/slices/editor/navigation/editor-navigation-history'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useShortcutKeyDetails } from '@/lib/keyboard/useShortcutLabel'
import { useTranslate } from '@/i18n/use-translate'

const buttonClassName =
  'p-1 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors flex-shrink-0 disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-muted-foreground'

export function EditorNavigationHistoryControls({
  worktreeId
}: {
  worktreeId: string
}): React.JSX.Element {
  const t = useTranslate()
  const backShortcut = useShortcutKeyDetails('editor.goBack')
  const forwardShortcut = useShortcutKeyDetails('editor.goForward')
  const canGoBack = useAppStore((state) =>
    canStepEditorNavigation(state.editorNavigationHistoryByWorktree[worktreeId], 'back')
  )
  const canGoForward = useAppStore((state) =>
    canStepEditorNavigation(state.editorNavigationHistoryByWorktree[worktreeId], 'forward')
  )

  return (
    <TooltipProvider>
      <div className="flex flex-shrink-0 items-center">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className={buttonClassName}
              onClick={() => useAppStore.getState().goBackEditor(worktreeId)}
              aria-label={t('auto.components.editor.EditorPanelHeader.goBack', 'Editor: Go Back')}
              disabled={!canGoBack}
            >
              <ArrowLeft size={14} />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {t('auto.components.editor.EditorPanelHeader.goBack', 'Editor: Go Back')}
            {backShortcut.keys.length > 0 && (
              <ShortcutKeyCombo
                keys={backShortcut.keys}
                doubleTap={backShortcut.doubleTap}
                className="ml-1.5"
              />
            )}
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className={buttonClassName}
              onClick={() => useAppStore.getState().goForwardEditor(worktreeId)}
              aria-label={t(
                'auto.components.editor.EditorPanelHeader.goForward',
                'Editor: Go Forward'
              )}
              disabled={!canGoForward}
            >
              <ArrowRight size={14} />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {t('auto.components.editor.EditorPanelHeader.goForward', 'Editor: Go Forward')}
            {forwardShortcut.keys.length > 0 && (
              <ShortcutKeyCombo
                keys={forwardShortcut.keys}
                doubleTap={forwardShortcut.doubleTap}
                className="ml-1.5"
              />
            )}
          </TooltipContent>
        </Tooltip>
      </div>
    </TooltipProvider>
  )
}
