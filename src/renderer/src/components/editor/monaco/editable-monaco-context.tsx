import { createContext, useMemo, useState, type ReactNode } from 'react'
import type { editor } from 'monaco-editor'

type EditableEditor = editor.IStandaloneCodeEditor | null

export const EditableMonacoContext = createContext<{
  editor: EditableEditor
  registerEditor: (editor: EditableEditor) => void
} | null>(null)

export function EditableMonacoProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [editor, registerEditor] = useState<EditableEditor>(null)
  const value = useMemo(() => ({ editor, registerEditor }), [editor])
  return <EditableMonacoContext value={value}>{children}</EditableMonacoContext>
}
