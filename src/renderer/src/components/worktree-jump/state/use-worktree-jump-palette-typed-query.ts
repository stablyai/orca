import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { takeCmdJTypedQuery } from '@/lib/workspace/search/palette/cmd-j-open-session'

/** Continues from what was typed while the palette's chunk loaded, as if typed here. */
export function useWorktreeJumpPaletteTypedQuery({
  openSession,
  inputRef,
  botsEnabled,
  enterBotScope,
  handleValueChange
}: {
  openSession: object | null
  inputRef: RefObject<HTMLInputElement | null>
  botsEnabled: boolean
  enterBotScope: (text: string) => void
  handleValueChange: (value: string, cursor: number) => void
}): (event: Event) => void {
  const continuesTypingRef = useRef(false)
  // On commit, not first render: React can hold a finished palette back while typing continues.
  useLayoutEffect(() => {
    const typed = openSession ? takeCmdJTypedQuery(openSession) : undefined
    if (typed === undefined) {
      return
    }
    continuesTypingRef.current = true
    if (botsEnabled && /^[@＠]/.test(typed)) {
      enterBotScope(typed.slice(1))
    } else {
      handleValueChange(typed, typed.length)
    }
  }, [botsEnabled, enterBotScope, handleValueChange, openSession])

  return useCallback(
    (event: Event) => {
      const input = inputRef.current
      if (!continuesTypingRef.current || !input) {
        return
      }
      continuesTypingRef.current = false
      // Radix would select the text, so the next key would replace it.
      event.preventDefault()
      input.focus()
      input.setSelectionRange(input.value.length, input.value.length)
    },
    [inputRef]
  )
}
