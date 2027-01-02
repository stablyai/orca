import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { useStartPageTaskFact } from '../use-start-page-task'
import { useSentPrompts } from '../../native-chat/prompt-history/prompt-history'
import { StartPagePromptHistory } from './StartPagePromptHistory'

/** Recent prompts for an empty task box: a button in its corner, or the up arrow. */
export function useStartPagePromptHistory(
  draftScopeKey: string,
  disabled: boolean
): {
  button: ReactNode
  visible: boolean
  onKeyDownCapture: (event: KeyboardEvent<HTMLElement>) => void
} {
  const prompts = useSentPrompts(useAppStateViewActive())
  const blank = useStartPageTaskFact(
    draftScopeKey,
    ({ text, images }) => text === '' && images.length === 0
  )
  const [asked, setAsked] = useState(false)
  const visible = blank && !disabled && prompts.length > 0
  const open = asked && visible
  if (asked && !visible) {
    setAsked(false)
  }
  return {
    visible,
    button: (
      <StartPagePromptHistory
        draftScopeKey={draftScopeKey}
        prompts={prompts}
        visible={visible}
        open={open}
        onOpenChange={setAsked}
      />
    ),
    onKeyDownCapture: (event) => {
      if (
        event.key !== 'ArrowUp' ||
        !visible ||
        event.defaultPrevented ||
        event.shiftKey ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isImeOwnedKeyboardEvent(event) ||
        !(event.target instanceof Element) ||
        !event.target.closest('[data-native-chat-prompt-editor]')
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      setAsked(true)
    }
  }
}
