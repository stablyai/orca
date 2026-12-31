import { useCallback, useState } from 'react'

/** An element to portal into, which can move between layouts without remounting what it holds. */
export function useMovableElement(): HTMLElement {
  const [element] = useState(() => {
    const created = document.createElement('div')
    created.className = 'contents'
    return created
  })
  return element
}

/** Where the element shows; render it in one place at a time. */
export function MovableElementSlot({ element }: { element: HTMLElement }): React.JSX.Element {
  const place = useCallback((slot: HTMLDivElement | null) => slot?.append(element), [element])
  return <div ref={place} className="contents" />
}
