import { useCallback, useRef, useState } from 'react'

const ORCA_YAML_TEMPLATE = `scripts:
  setup: |
    pnpm worktree:setup
  archive: |
    echo "Cleaning up before archive"`

export function useCopiedOrcaYamlTemplate(): {
  copiedTemplate: boolean
  setRootRef: (node: HTMLDivElement | null) => void
  handleCopyTemplate: () => Promise<void>
} {
  const [copiedTemplate, setCopiedTemplate] = useState(false)
  const resetTimerRef = useRef<number | null>(null)
  const isMountedRef = useRef(false)

  const clearResetTimer = useCallback((): void => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current)
      resetTimerRef.current = null
    }
  }, [])

  const setRootRef = useCallback(
    (node: HTMLDivElement | null) => {
      isMountedRef.current = node !== null
      if (node === null) {
        clearResetTimer()
      }
    },
    [clearResetTimer]
  )

  const handleCopyTemplate = useCallback(async (): Promise<void> => {
    await window.api.ui.writeClipboardText(ORCA_YAML_TEMPLATE)
    if (!isMountedRef.current) {
      return
    }
    clearResetTimer()
    setCopiedTemplate(true)
    resetTimerRef.current = window.setTimeout(() => {
      resetTimerRef.current = null
      setCopiedTemplate(false)
    }, 1500)
  }, [clearResetTimer])

  return { copiedTemplate, setRootRef, handleCopyTemplate }
}
