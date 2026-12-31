import { useState } from 'react'

/** What changing the open board row holds: one busy mark. */
export function useProjectRowEditorState() {
  const [projectMutating, setProjectMutating] = useState(false)
  return { projectMutating, setProjectMutating }
}

export type ProjectRowEditorState = ReturnType<typeof useProjectRowEditorState>
