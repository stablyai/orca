import { useEffect } from 'react'
import { BROWSER_ANNOTATE_SURFACE_ATTRIBUTE } from '@/components/browser-pane/annotate/palette/annotate-esc-ownership'
import { canNavigateWorktreeHistory } from '@/app-shell/chrome/titlebar-worktree-history-controls'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { runBuiltInOrReplacement } from '@/lib/plugins/commands/plugin-command-replacements'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store/index'
import {
  hasActiveMiddleClickAutoscroll,
  isCancellingMiddleClickAutoscrollButton
} from './middle-click-autoscroll'

export type MouseHistoryDirection = 'back' | 'forward'

const BROWSER_PAGE_SURFACE_SELECTOR = [
  'webview',
  '[data-browser-page-viewport-id]',
  '[data-browser-page-mouse-history]',
  '[data-browser-page-scroller]',
  `[${BROWSER_ANNOTATE_SURFACE_ATTRIBUTE}]`
].join(', ')

export function mouseHistoryDirectionForButton(button: number): MouseHistoryDirection | null {
  return button === 3 ? 'back' : button === 4 ? 'forward' : null
}

function isBrowserPageSurfaceTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(BROWSER_PAGE_SURFACE_SELECTOR) !== null
}

function hasAnyModifier(event: MouseEvent): boolean {
  return event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
}

/**
 * Steps worktree history on mouse Back/Forward side buttons (DOM buttons 3/4) when the press
 * starts and ends on an Orca surface, yielding to embedded browser pages and preventing the host
 * document from navigating away.
 */
export function installMouseHistoryButtons(
  targetWindow: Window,
  onNavigate: (direction: MouseHistoryDirection) => void
): () => void {
  let armedDirection: MouseHistoryDirection | null = null

  const onMouseDown = (event: MouseEvent): void => {
    const direction = mouseHistoryDirectionForButton(event.button)
    if (!direction) {
      return
    }
    if (hasAnyModifier(event) || isBrowserPageSurfaceTarget(event.target)) {
      armedDirection = null
      return
    }
    // Autoscroll owns this press when it is active (it cancels on press, and may be
    // installed after this listener) or when it already cancelled this button.
    if (hasActiveMiddleClickAutoscroll() || isCancellingMiddleClickAutoscrollButton(event.button)) {
      armedDirection = null
      return
    }
    event.preventDefault()
    armedDirection = direction
  }

  const onMouseUp = (event: MouseEvent): void => {
    const direction = mouseHistoryDirectionForButton(event.button)
    if (!direction) {
      return
    }
    const armed = armedDirection
    armedDirection = null
    if (hasAnyModifier(event) || isBrowserPageSurfaceTarget(event.target)) {
      return
    }
    if (hasActiveMiddleClickAutoscroll() || isCancellingMiddleClickAutoscrollButton(event.button)) {
      return
    }
    event.preventDefault()
    if (armed !== direction) {
      return
    }
    if (
      event.target instanceof Element &&
      event.target.closest('[data-shortcut-recorder-active]') !== null
    ) {
      return
    }
    onNavigate(direction)
  }

  const onAuxClick = (event: MouseEvent): void => {
    if (mouseHistoryDirectionForButton(event.button) === null) {
      return
    }
    if (hasAnyModifier(event) || isBrowserPageSurfaceTarget(event.target)) {
      return
    }
    event.preventDefault()
  }

  const onBlur = (): void => {
    armedDirection = null
  }

  targetWindow.addEventListener('mousedown', onMouseDown, { capture: true })
  targetWindow.addEventListener('mouseup', onMouseUp, { capture: true })
  targetWindow.addEventListener('auxclick', onAuxClick, { capture: true })
  targetWindow.addEventListener('blur', onBlur)
  return () => {
    targetWindow.removeEventListener('mousedown', onMouseDown, { capture: true })
    targetWindow.removeEventListener('mouseup', onMouseUp, { capture: true })
    targetWindow.removeEventListener('auxclick', onAuxClick, { capture: true })
    targetWindow.removeEventListener('blur', onBlur)
  }
}

export function useMouseHistoryButtons(): void {
  useEffect(
    () =>
      installMouseHistoryButtons(window, (direction) => {
        const store = useAppStore.getState()
        if (
          selectWorktreeCreationSurfaceShown(store) ||
          !canNavigateWorktreeHistory(store) ||
          isModalBackdropShown()
        ) {
          return
        }
        if (direction === 'back') {
          runBuiltInOrReplacement('worktree.history.back', () => store.goBackWorktree())
        } else {
          runBuiltInOrReplacement('worktree.history.forward', () => store.goForwardWorktree())
        }
      }),
    []
  )
}
