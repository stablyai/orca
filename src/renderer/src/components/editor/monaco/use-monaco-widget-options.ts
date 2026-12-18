import { useLayoutEffect, useState } from 'react'
import { monacoFindOptions } from './monaco-find-options'

export function useMonacoWidgetOptions() {
  const [options] = useState(() => {
    // Escape the pane's clipping boundary while keeping Monaco's theme and staying below dialogs.
    const host = document.createElement('div')
    host.className = 'monaco-editor absolute top-0 left-0 z-40 size-0'
    return { find: monacoFindOptions, overflowWidgetsDomNode: host, fixedOverflowWidgets: true }
  })

  useLayoutEffect(() => {
    const host = options.overflowWidgetsDomNode
    document.body.appendChild(host)
    return () => host.remove()
  }, [options])

  return options
}
