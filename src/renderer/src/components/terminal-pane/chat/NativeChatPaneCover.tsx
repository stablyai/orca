import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { useCoveredTerminalFocusHandoff } from './use-covered-terminal-focus-handoff'
import { requestNativeChatCoverPaste } from '../input/paste/native-chat-cover-paste'
import { setWebglChatCoverOccluded } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-hidden-canvas-release'
import { restoreWebglAfterChatCover } from '@/lib/pane-manager/terminal-rendering/pane-webgl-reattach'

function setNativeChatPaneCovered(
  container: ManagedPane['container'],
  cover: HTMLElement | null,
  covered: boolean
): void {
  if (covered) {
    container.setAttribute('data-native-chat-covered', '')
    return
  }
  const hasOtherCover = Array.from(container.children).some(
    (child) => child !== cover && child.classList.contains('native-chat-pane-shell')
  )
  if (!hasOtherCover) {
    container.removeAttribute('data-native-chat-covered')
  }
}

/** The cover owns focus and paste for its pane until a chat input can take them. */
export function NativeChatPaneCover({
  pane,
  children
}: {
  pane: Pick<ManagedPane, 'container' | 'terminal'>
  children: ReactNode
}): React.JSX.Element {
  const coverRef = useRef<HTMLDivElement>(null)
  useCoveredTerminalFocusHandoff(coverRef, pane.terminal)
  // Collapse the occluded WebGL backing/atlas while covered (keeping the context alive) and mark
  // the pane so terminal.css hides covered xterm canvases without broad :has() invalidation.
  useLayoutEffect(() => {
    const cover = coverRef.current
    const container = pane.container
    setNativeChatPaneCovered(container, cover, true)
    setWebglChatCoverOccluded(pane.terminal, true)
    return () => {
      setNativeChatPaneCovered(container, cover, false)
      setWebglChatCoverOccluded(pane.terminal, false)
      restoreWebglAfterChatCover(pane.terminal)
    }
  }, [pane.container, pane.terminal])
  return (
    <div
      ref={coverRef}
      tabIndex={-1}
      className="native-chat-pane-shell absolute inset-0 z-10 flex min-h-0 min-w-0 bg-chat-canvas focus:outline-none"
      onPaste={(event) => {
        // Chat inputs claim their pastes first; one that reaches here found no chat input.
        if (event.defaultPrevented || isEditableTarget(event.target)) {
          return
        }
        event.preventDefault()
        requestNativeChatCoverPaste(pane)
      }}
    >
      {children}
    </div>
  )
}
