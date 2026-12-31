import { useCallback } from 'react'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useAccessibilityAnnouncer } from '../../platform/accessibility/accessibility-announcer'
import {
  holdNeedsYouAnswer,
  type HoldNeedsYouAnswerOptions,
  type NeedsYouSend
} from './needs-you-held-answers'

/** Takes a ready answer at once and sends it when its Undo has passed; `key` is needsYouQuestionKey's. */
export function useHoldItemAnswer(): (
  key: string,
  text: string,
  send: NeedsYouSend,
  options?: Pick<HoldNeedsYouAnswerOptions, 'keepsFailure'>
) => void {
  const t = useMobileTranslation()
  const announce = useAccessibilityAnnouncer()
  return useCallback(
    (key, text, send, options) => {
      const { says } = holdNeedsYouAnswer(
        key,
        t('bots.needs.sent', 'Sent “{{answer}}”', { answer: text }),
        send,
        { ...options, text }
      )
      void announce(`${says}. ${t('bots.access.undo', 'Undo')}`)
    },
    [t, announce]
  )
}
