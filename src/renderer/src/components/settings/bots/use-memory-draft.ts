import { useRef, useState } from 'react'

export type MemoryChange = () => Promise<void>

export function useMemoryDraft() {
  const [text, setText] = useState('')
  // Keep the submitted change through refresh, until the user starts another draft.
  const submitted = useRef<MemoryChange | null>(null)
  const forgetting = useRef(new Set<MemoryChange>())
  return {
    text,
    submitted,
    forgetting,
    canSaveOnClose: () => !submitted.current && forgetting.current.size === 0,
    update: (next: string) => {
      if (next !== '') {
        submitted.current = null
        forgetting.current.clear()
      }
      setText(next)
    }
  }
}
