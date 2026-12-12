import { useCallback, useEffect, useState } from 'react'
import { getPRFileSectionKey } from '@/components/github/pr-file-diff-mapping'

export function usePRFileActiveSection(
  entrySignature: string
): [string | null, (key: string | null) => void] {
  const [state, setState] = useState({ entrySignature, key: null as string | null })
  const setActiveSection = useCallback(
    (key: string | null) => setState({ entrySignature, key }),
    [entrySignature]
  )
  return [state.entrySignature === entrySignature ? state.key : null, setActiveSection]
}

export function useScrollToPRFileSection(
  scrollToFilePath: string | null | undefined,
  sectionsLength: number,
  sectionIndexByKey: Map<string, number>,
  virtualizer: { scrollToIndex: (index: number, opts?: { align?: 'start' }) => void },
  setActiveSection: (key: string | null) => void,
  pendingRestoreScrollTopRef: { current: number | null },
  onHandled?: () => void
): void {
  useEffect(() => {
    if (!scrollToFilePath) {
      return
    }
    pendingRestoreScrollTopRef.current = null
    if (sectionsLength === 0) {
      return
    }
    const targetKey = getPRFileSectionKey(scrollToFilePath)
    const index = sectionIndexByKey.get(targetKey)
    if (index !== undefined) {
      virtualizer.scrollToIndex(index, { align: 'start' })
      setActiveSection(targetKey)
    }
    onHandled?.()
  }, [
    onHandled,
    pendingRestoreScrollTopRef,
    scrollToFilePath,
    sectionIndexByKey,
    sectionsLength,
    setActiveSection,
    virtualizer
  ])
}
