import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { botMentionsAt } from '../../../../../../src/shared/bots/bot-mention-context'
import {
  COMPOSER_LINE_HEIGHT,
  COMPOSER_TEXT_SIZE,
  MESSAGE_PADDING_HORIZONTAL,
  MESSAGE_PADDING_VERTICAL
} from '../../../../components/composer-input/composer-input-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileBotMentionPill } from './MobileBotMentionPill.web'
import type { MobileNativeChatComposerFieldProps } from './mobile-native-chat-composer-field-skill'

// React Native Web's `System` font, which its text fields use.
const SYSTEM_FONT =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif'

export const FIELD_TEXT_STYLE: CSSProperties = {
  boxSizing: 'border-box',
  width: '100%',
  margin: 0,
  fontFamily: SYSTEM_FONT,
  fontSize: COMPOSER_TEXT_SIZE,
  lineHeight: `${COMPOSER_LINE_HEIGHT}px`,
  padding: `${MESSAGE_PADDING_VERTICAL}px ${MESSAGE_PADDING_HORIZONTAL}px`,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'break-word',
  gridArea: '1 / 1'
}

/** The draft with the words heard so far between its halves, drawn over the hidden field while
 *  dictating; the field itself is never written then, which would end the keyboard's own input. */
export function DictationCopy({
  preview,
  skillToken,
  bots,
  maxHeight
}: {
  preview: NonNullable<MobileNativeChatComposerFieldProps['dictationPreview']>
  skillToken: string | null
  bots: MobileNativeChatComposerFieldProps['mentionBots']
  maxHeight: number
}) {
  const colors = useMobileColors()
  const frame = useRef<HTMLDivElement>(null)
  const heard = useRef<HTMLSpanElement>(null)
  // The line holding the newest word sits at the bottom, whatever the draft holds after it.
  useLayoutEffect(() => {
    const box = frame.current
    const end = heard.current
    const copy = box?.firstElementChild
    if (box && end && copy instanceof HTMLElement) {
      const shift = Math.min(0, box.clientHeight - (end.offsetTop + COMPOSER_LINE_HEIGHT))
      copy.style.transform = `translateY(${shift}px)`
    }
  })
  const skill = skillToken && preview.before.startsWith(skillToken) ? skillToken : ''
  const draft = (text: string): ReactNode[] => {
    const parts: ReactNode[] = []
    let at = 0
    for (const { start, end, ...mention } of botMentionsAt(text)) {
      parts.push(
        text.slice(at, start),
        <MobileBotMentionPill key={start} attrs={mention} selected={false} bots={bots} />
      )
      at = end
    }
    parts.push(text.slice(at))
    return parts
  }
  return (
    <div
      ref={frame}
      aria-hidden
      style={{ gridArea: '1 / 1', overflow: 'hidden', maxHeight, pointerEvents: 'none' }}
    >
      <div style={{ ...FIELD_TEXT_STYLE, position: 'relative', color: colors.textPrimary }}>
        {skill ? (
          <span style={{ color: colors.skillToken, backgroundColor: colors.skillTokenSurface }}>
            {skill}
          </span>
        ) : null}
        {draft(preview.before.slice(skill.length))}
        <span style={{ color: colors.textMuted }}>{preview.text}</span>
        <span ref={heard} />
        {draft(preview.after)}
      </div>
    </div>
  )
}
