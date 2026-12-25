import { hoveredRichMarkdownHistory } from '@/components/editor/rich-markdown/viewport/rich-markdown-history'
import { canNavigateWorktreeHistory } from '@/app-shell/chrome/titlebar-worktree-history-controls'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { runBuiltInOrReplacement } from '@/lib/plugins/commands/plugin-command-replacements'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store/index'

export function navigateWorktreeHistoryFromShortcut(
  direction: 'back' | 'forward',
  source?: 'mouse' | 'swipe'
): void {
  const store = useAppStore.getState()
  if (selectWorktreeCreationSurfaceShown(store) || !canNavigateWorktreeHistory(store)) {
    return
  }
  // Keyboard shortcuts and browser fallback always address the workspace.
  if (source && (isModalBackdropShown() || hoveredRichMarkdownHistory()?.navigate(direction))) {
    return
  }
  if (direction === 'back') {
    runBuiltInOrReplacement('worktree.history.back', () => store.goBackWorktree())
  } else {
    runBuiltInOrReplacement('worktree.history.forward', () => store.goForwardWorktree())
  }
}
