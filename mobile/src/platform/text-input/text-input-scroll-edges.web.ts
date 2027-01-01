import { useCallback, useEffect, useState, type RefObject } from 'react'
import type { TextInputInstance } from 'react-native'
import type { TextScrollEdges } from './text-input-scroll-edges'

// The text's own padding, which hides nothing.
const SLACK = 4

/** Whether text is scrolled out of sight above or below. */
export function useTextInputScrollEdges(
  input: RefObject<TextInputInstance | null>,
  value: string
): { edges: TextScrollEdges; onScroll: (() => void) | undefined } {
  const [edges, setEdges] = useState<TextScrollEdges>({ above: false, below: false })
  const read = useCallback(() => {
    const field: unknown = input.current
    if (!(field instanceof HTMLTextAreaElement)) {
      return
    }
    const above = field.scrollTop > SLACK
    const below = field.scrollHeight - field.clientHeight - field.scrollTop > SLACK
    setEdges((held) => (held.above === above && held.below === below ? held : { above, below }))
  }, [input])
  useEffect(() => {
    read()
    const field: unknown = input.current
    if (!(field instanceof HTMLTextAreaElement)) {
      return
    }
    // The keyboard changes how much of the text fits.
    const sizes = new ResizeObserver(read)
    sizes.observe(field)
    return () => sizes.disconnect()
  }, [input, read])
  useEffect(read, [read, value])
  return { edges, onScroll: read }
}
