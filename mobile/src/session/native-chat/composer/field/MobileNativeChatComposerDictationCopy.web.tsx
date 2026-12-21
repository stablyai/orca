import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import * as S from '../../../../components/composer-input/composer-input-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobilePromptPill } from './MobileBotMentionPill.web'
import { promptLinesIn } from './mobile-bot-prompt-document.web'
import type { MobileNativeChatComposerFieldProps } from './mobile-native-chat-composer-field-skill'

export const FIELD_TEXT_STYLE: CSSProperties = {
  boxSizing: 'border-box',
  width: '100%',
  margin: 0,
  fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  fontSize: S.COMPOSER_TEXT_SIZE,
  lineHeight: `${S.COMPOSER_LINE_HEIGHT}px`,
  padding: `${S.MESSAGE_PADDING_VERTICAL}px ${S.MESSAGE_PADDING_HORIZONTAL}px`,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'break-word',
  gridArea: '1 / 1'
}

export function DictationCopy(props: {
  preview: NonNullable<MobileNativeChatComposerFieldProps['dictationPreview']>
  skillToken: string | null
  bots: MobileNativeChatComposerFieldProps['mentionBots']
  imageCount: number
  maxHeight: number
}) {
  const { preview, skillToken, bots, imageCount, maxHeight } = props
  const colors = useMobileColors()
  const frame = useRef<HTMLDivElement>(null)
  const heard = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const copy = frame.current?.firstElementChild
    if (frame.current && heard.current && copy instanceof HTMLElement) {
      const dy = frame.current.clientHeight - (heard.current.offsetTop + S.COMPOSER_LINE_HEIGHT)
      copy.style.transform = `translateY(${Math.min(0, dy)}px)`
    }
  })
  const skill = skillToken && preview.before.startsWith(skillToken) ? skillToken : ''
  const full = preview.before + preview.text + preview.after
  const heardEnd = preview.before.length + preview.text.length
  const draft = (from: number, to: number): ReactNode[] =>
    promptLinesIn(full, imageCount, from, to)
      .flatMap((parts, line) => (line ? [{ type: 'text', text: '\n' }, ...parts] : parts))
      .map((part, at) =>
        part.type === 'text' ? (
          part.text
        ) : (
          <MobilePromptPill
            key={at}
            pill={{ kind: part.type ?? '', attrs: part.attrs ?? {}, selected: false }}
            bots={bots}
          />
        )
      )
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
        {draft(skill.length, preview.before.length)}
        <span style={{ color: colors.textMuted }}>{preview.text}</span>
        <span ref={heard} />
        {draft(heardEnd, full.length)}
      </div>
    </div>
  )
}
