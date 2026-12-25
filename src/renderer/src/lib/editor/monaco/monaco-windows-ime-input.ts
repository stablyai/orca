import type * as Monaco from 'monaco-editor'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'

type EditContextOptions = { editContext?: boolean }

const installedMonacoNamespaces = new WeakSet<object>()

export function defaultMonacoEditContext(
  options: EditContextOptions | undefined,
  isWindows: boolean
): EditContextOptions | undefined {
  if (!isWindows) {
    return options
  }
  return { ...options, editContext: options?.editContext ?? false }
}

// Microsoft Pinyin does not draw its candidate window for Monaco's EditContext input on Windows.
export function installMonacoWindowsImeInput(
  monaco: typeof Monaco,
  isWindows = isWindowsUserAgent()
): void {
  if (!isWindows || installedMonacoNamespaces.has(monaco)) {
    return
  }

  const originalCreate = monaco.editor.create
  monaco.editor.create = (domElement, options, override) =>
    originalCreate(domElement, defaultMonacoEditContext(options, true), override)

  const originalCreateDiffEditor = monaco.editor.createDiffEditor
  monaco.editor.createDiffEditor = (domElement, options, override) =>
    originalCreateDiffEditor(domElement, defaultMonacoEditContext(options, true), override)

  installedMonacoNamespaces.add(monaco)
}
