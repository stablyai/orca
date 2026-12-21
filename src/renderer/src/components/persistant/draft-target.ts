import type { RefObject } from 'react'
import type { NativeChatComposerHandle } from '../native-chat/composer/native-chat-composer-types'
import type { DraftTarget } from './Persistant'

export function draftTargetFor(
  submissions: readonly { dispatchState: string; clientMessageId: string }[],
  ref: RefObject<NativeChatComposerHandle | null>,
  shown: boolean
): DraftTarget {
  return {
    message: submissions.findLast((s) => s.dispatchState === 'accepted')?.clientMessageId ?? null,
    append: (summary) => {
      const composer = ref.current
      if (!shown || !composer?.acceptsText() || composer.isComposing?.()) {
        return false
      }
      composer.appendText(summary, { glow: true })
      return true
    }
  }
}
