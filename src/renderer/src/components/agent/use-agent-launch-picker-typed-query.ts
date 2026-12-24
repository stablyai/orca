import { useCallback, useRef, useState, type KeyboardEvent } from 'react'
import { isTypedCharacterKey } from './AgentLaunchPickerTriggerLabel'

/** The search text typed before the popup's search field exists, which seeds that field. */
export function useAgentLaunchPickerTypedQuery() {
  const [initialQuery, setInitialQuery] = useState('')
  const loadingRows = useRef<HTMLDivElement>(null)
  const onLoadingKeyDown = useCallback((event: KeyboardEvent) => {
    // Once the popup's chunk replaces its loading rows, keys belong to what it shows.
    if (!loadingRows.current) {
      return
    }
    if (isTypedCharacterKey(event)) {
      event.preventDefault()
      setInitialQuery((query) => (query + event.key).trimStart())
    } else if (event.key === 'Backspace') {
      event.preventDefault()
      setInitialQuery((query) => query.slice(0, -1))
    }
  }, [])
  return { initialQuery, setInitialQuery, loadingRows, onLoadingKeyDown }
}
