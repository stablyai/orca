import { createContext, useContext, useLayoutEffect, useRef, type RefObject } from 'react'

// Why: split panes and hidden worktrees keep editors mounted; only the focused pane answers app commands.
export const EditorCommandOwnerContext = createContext(false)

// Defaults to true for standalone/test mounts; EditorPanel binds it to pane focus so remounting an unfocused split cannot steal focus.
export const EditorAutoFocusOwnerContext = createContext(true)

export function useEditorAutoFocusOwnerRef(): RefObject<boolean> {
  const isOwner = useContext(EditorAutoFocusOwnerContext)
  const ref = useRef(isOwner)
  useLayoutEffect(() => {
    ref.current = isOwner
  }, [isOwner])
  return ref
}
