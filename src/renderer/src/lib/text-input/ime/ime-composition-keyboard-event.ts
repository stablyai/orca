import { useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'

type ImeKeyboardEvent = {
  isComposing?: boolean
  keyCode?: number
  nativeEvent?: { isComposing?: boolean; keyCode?: number }
}

/** True when the IME, rather than Orca, owns a keyboard event. Generic so synthetic, native, and
 * gesture events each pass their own richer shape. */
export function isImeOwnedKeyboardEvent<KeyEvent extends ImeKeyboardEvent>(
  event: KeyEvent
): boolean {
  return (
    event.isComposing === true ||
    event.keyCode === 229 ||
    event.nativeEvent?.isComposing === true ||
    event.nativeEvent?.keyCode === 229
  )
}

/** True when `code` is the physical Enter key or unknown, as IMEs report for processed keys. */
export function isEnterOrUnknownCode(code: string | undefined): boolean {
  return !code || code === 'Unidentified' || code === 'Enter' || code === 'NumpadEnter'
}

type ImeCommit = Pick<CompositionEvent, 'data' | 'timeStamp'>
const MAC_CONFIRM_ENTER_MS = 50
const CANDIDATE_TEXT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u

/** Pass the commit event to catch a macOS confirm Enter delivered after compositionend. */
export function useImeEnterGestureOwnership(): {
  isComposing: () => boolean
  ownsKeyDown: (event: ReactKeyboardEvent) => boolean
  reset: () => void
  setComposing: (active: boolean, commit?: ImeCommit) => void
} {
  const composingRef = useRef(false)
  const candidateCommittedAt = useRef<number | null>(null)

  return useMemo(
    () => ({
      isComposing: () => composingRef.current,
      ownsKeyDown: (event: ReactKeyboardEvent): boolean => {
        const committedAt = candidateCommittedAt.current
        candidateCommittedAt.current = null
        const processEnter = event.key === 'Process' && isEnterOrUnknownCode(event.code)
        if (event.key !== 'Enter' && !processEnter) {
          return false
        }
        if (composingRef.current || isImeOwnedKeyboardEvent(event)) {
          return true
        }
        if (
          committedAt !== null &&
          event.key === 'Enter' &&
          !event.shiftKey &&
          !event.altKey &&
          !event.metaKey &&
          !event.ctrlKey &&
          Math.abs(event.timeStamp - committedAt) < MAC_CONFIRM_ENTER_MS
        ) {
          // The IME has finished, so the editor would otherwise insert a newline.
          event.preventDefault()
          return true
        }
        return false
      },
      reset: () => {
        composingRef.current = false
        candidateCommittedAt.current = null
      },
      setComposing: (active: boolean, commit?: ImeCommit) => {
        // Hangul and Vietnamese IMEs pass the user's own Enter through on commit.
        candidateCommittedAt.current =
          !active &&
          composingRef.current &&
          commit &&
          getShortcutPlatform() === 'darwin' &&
          CANDIDATE_TEXT.test(commit.data)
            ? commit.timeStamp
            : null
        composingRef.current = active
      }
    }),
    []
  )
}

/** Ignore candidate-confirming Enter in commit inputs; isComposing covers most browsers and keyCode 229 covers IMEs missing that flag. */
export function isImeCompositionKeyDown(event: ReactKeyboardEvent): boolean {
  return isImeOwnedKeyboardEvent(event)
}
