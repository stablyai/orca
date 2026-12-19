import { createContext, useContext, useLayoutEffect, useState } from 'react'
import type { editor } from 'monaco-editor'
import { OverlayFocusScope } from '@/components/ui/use-overlay-focus-scope'

export const EditorSlotVisibilityContext = createContext(true)

export function useMonacoOverflowWidgetOptions() {
  const isVisible = useContext(EditorSlotVisibilityContext)
  const overlay = useContext(OverlayFocusScope)
  const [options] = useState(() => {
    // Keep widgets inside the overlay's focus and pointer boundary.
    if (overlay) {
      return undefined
    }
    const host = document.createElement('div')
    host.className = 'monaco-editor fixed! top-0 left-0 z-40 size-0 titlebar-no-drag'
    return { overflowWidgetsDomNode: host, fixedOverflowWidgets: true }
  })
  // The external host no longer inherits display:none from a hidden editor slot.
  useLayoutEffect(() => {
    options?.overflowWidgetsDomNode.toggleAttribute('hidden', !isVisible)
  }, [isVisible, options])

  return options
}

export function mountMonacoOverflowWidgets(
  instance: editor.ICodeEditor,
  host: HTMLElement | undefined
) {
  if (!host) {
    return
  }
  const container = instance.getContainerDomNode()
  // Escape pane clipping without leaving the floating workspace's stacking context.
  const parent = container.closest('[data-floating-terminal-panel]') ?? container.ownerDocument.body
  parent.appendChild(host)
  instance.onDidDispose(() => host.remove())
}
