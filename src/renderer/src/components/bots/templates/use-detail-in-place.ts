import { useEffect, useState, type RefObject } from 'react'

// Below this dialog width the detail column folds away (the @max-[56rem] classes, 896px) and a row opens
// the detail in place of the list.
const DETAIL_COLUMN_MIN_WIDTH = 896

export function useDetailInPlace(contentRef: RefObject<HTMLElement | null>): {
  inPlace: boolean
  setInPlace: (inPlace: boolean) => void
  narrow: () => boolean
} {
  const [inPlace, setInPlace] = useState(false)

  // Grown back past the fold, the detail column shows again; narrowing later starts from the list.
  useEffect(() => {
    const content = contentRef.current
    if (!inPlace || !content) {
      return
    }
    const observer = new ResizeObserver(() => {
      if (content.clientWidth >= DETAIL_COLUMN_MIN_WIDTH) {
        setInPlace(false)
      }
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [inPlace, contentRef])

  return {
    inPlace,
    setInPlace,
    narrow: () => (contentRef.current?.clientWidth ?? 0) < DETAIL_COLUMN_MIN_WIDTH
  }
}
