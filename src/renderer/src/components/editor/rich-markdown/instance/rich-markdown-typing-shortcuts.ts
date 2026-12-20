import { useEffect } from 'react'
import type { Editor } from '@tiptap/react'
import type { Plugin } from '@tiptap/pm/state'
import { useAppStoreKey } from '@/store/use-app-store-keys'

type RemovedPlugin = { plugin: Plugin; index: number }

const removedPluginsByEditor = new WeakMap<Editor, RemovedPlugin[]>()

// Tiptap marks its input-rule plugins this way and names the Link autolink plugin's key "autolink".
function isTypingShortcutPlugin(plugin: Plugin): boolean {
  const key: unknown = 'key' in plugin ? plugin.key : undefined
  return (
    plugin.spec.isInputRules === true || (typeof key === 'string' && /^autolink\$\d*$/.test(key))
  )
}

/** Turns Markdown typing shortcuts and typed autolinks off or back on without rebuilding the editor. */
export function setRichMarkdownTypingShortcutsEnabled(editor: Editor, enabled: boolean): void {
  if (editor.isDestroyed) {
    return
  }
  const removed = removedPluginsByEditor.get(editor)
  if (enabled === !removed) {
    return
  }
  const { view } = editor
  let plugins: Plugin[]
  if (removed) {
    // Why: search and paste history append plugins while the shortcuts are off; old indexes keep the original order.
    plugins = [...view.state.plugins]
    for (const { plugin, index } of removed) {
      plugins.splice(Math.min(index, plugins.length), 0, plugin)
    }
    removedPluginsByEditor.delete(editor)
  } else {
    const nextRemoved: RemovedPlugin[] = []
    plugins = view.state.plugins.filter((plugin, index) => {
      if (!isTypingShortcutPlugin(plugin)) {
        return true
      }
      nextRemoved.push({ plugin, index })
      return false
    })
    removedPluginsByEditor.set(editor, nextRemoved)
  }
  view.updateState(view.state.reconfigure({ plugins }))
}

export function useRichMarkdownTypingShortcuts(editor: Editor | null): void {
  const enabled = useAppStoreKey(
    'settings',
    (settings) => settings?.richMarkdownTypingShortcutsEnabled ?? true
  )
  useEffect(() => {
    if (!editor) {
      return
    }
    const apply = (): void => setRichMarkdownTypingShortcutsEnabled(editor, enabled)
    if (editor.isInitialized) {
      apply()
      return
    }
    // The plugins only exist once the view is mounted.
    editor.on('create', apply)
    return () => {
      editor.off('create', apply)
    }
  }, [editor, enabled])
}
