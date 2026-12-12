import type { Monaco } from '@monaco-editor/react'
import type { editor, IDisposable } from 'monaco-editor'
import type { MonacoEditorMountParams } from './monaco-editor-mount-params'

export function installMonacoGutterLineMenu(
  editorInstance: editor.IStandaloneCodeEditor,
  monaco: Monaco,
  menu: MonacoEditorMountParams['gutterMenu']
): IDisposable {
  return editorInstance.onMouseDown((e) => {
    if (
      !e.event.rightButton ||
      e.target.type !== monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS
    ) {
      return
    }
    e.event.preventDefault()
    e.event.stopPropagation()
    const line = e.target.position?.lineNumber ?? 1
    menu.setGutterMenuSelection(editorInstance.getSelection())
    editorInstance.setPosition({ lineNumber: line, column: 1 })
    menu.setGutterMenuLine(line)
    menu.setGutterMenuPoint({ x: e.event.posx, y: e.event.posy })
    menu.setGutterMenuOpen(true)
  })
}
