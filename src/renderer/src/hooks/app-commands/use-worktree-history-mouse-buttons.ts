import { useEffect } from 'react'
import { dispatchAppCommand } from '@/lib/app-commands/app-command-dispatch'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'

// Mouse Back / Forward side buttons, following Chromium's MouseEvent.button numbering.
const HISTORY_ACTION_BY_BUTTON: Readonly<
  Record<number, 'worktree.history.back' | 'worktree.history.forward'>
> = {
  3: 'worktree.history.back',
  4: 'worktree.history.forward'
}

/**
 * Mouse Back/Forward side buttons step the same workspace history the keyboard chord does, routed
 * through `dispatchAppCommand` so plugin command replacements and creation-layout guards apply.
 * Surfaces with their own history (streamed browser pages, open bot items, `<webview>` guests) claim
 * the press before it reaches `window`.
 */
export function useWorktreeHistoryMouseButtons(): void {
  useEffect(() => {
    const onMouseUp = (event: MouseEvent): void => {
      if (event.defaultPrevented || isModalBackdropShown()) {
        return
      }
      const actionId = HISTORY_ACTION_BY_BUTTON[event.button]
      if (actionId) {
        dispatchAppCommand(actionId, 'pointer')
      }
    }
    window.addEventListener('mouseup', onMouseUp)
    return () => window.removeEventListener('mouseup', onMouseUp)
  }, [])
}
