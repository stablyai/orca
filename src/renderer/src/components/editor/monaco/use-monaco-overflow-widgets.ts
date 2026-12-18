import { useContext, useState } from 'react'
import type { Monaco } from '@monaco-editor/react'
import type { editor } from 'monaco-editor'
import { OverlayFocusScope } from '@/components/ui/use-overlay-focus-scope'

export function useMonacoOverflowWidgetOptions() {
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
  return options
}

export function withOverflowWidgets<T extends editor.ICodeEditor | editor.IDiffEditor>(
  options: Pick<editor.IEditorConstructionOptions, 'overflowWidgetsDomNode'>,
  onMount: (instance: T, monaco: Monaco) => void
) {
  const host = options.overflowWidgetsDomNode
  if (!host) {
    return onMount
  }
  return (instance: T, monaco: Monaco) => {
    const container = instance.getContainerDomNode()
    // Escape pane clipping without leaving the floating workspace's stacking context.
    const parent =
      container.closest('[data-floating-terminal-panel]') ?? container.ownerDocument.body
    parent.appendChild(host)
    // Monaco's diff wrapper does not fire onDidDispose, but its code editors do.
    const owner = 'getModifiedEditor' in instance ? instance.getModifiedEditor() : instance
    owner.onDidDispose(() => host.remove())
    onMount(instance, monaco)
  }
}
