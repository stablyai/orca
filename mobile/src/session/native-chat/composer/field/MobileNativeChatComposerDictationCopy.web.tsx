import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { botMentionText } from '../../../../../../src/shared/native-chat/input/composer/dom/bot-mention'
import * as S from '../../../../components/composer-input/composer-input-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobilePromptPill } from './MobileBotMentionPill.web'
import {
  IMAGE_REFERENCE_NODE,
  imageMarker,
  imageMarkersAt,
  promptLinesIn,
  type ImageMarkerSpan
} from './mobile-bot-prompt-lines'
import type { MobileNativeChatComposerFieldProps } from './mobile-native-chat-composer-field-skill'

const EMPTY_MARKERS: readonly ImageMarkerSpan[] = []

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
  const t = useMobileTranslation()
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
  const hasDraftRanges = skill.length < preview.before.length || heardEnd < full.length
  const markers =
    imageCount > 0 && hasDraftRanges ? imageMarkersAt(full, imageCount) : EMPTY_MARKERS
  const draft = (from: number, to: number): ReactNode[] => {
    if (from >= to) {
      return []
    }
    const nodes: ReactNode[] = []
    const lines = promptLinesIn(full, imageCount, from, to, markers)
    let cursor = from
    for (let line = 0; line < lines.length; line++) {
      if (line > 0) {
        nodes.push('\n')
        cursor += 1
      }
      const parts = lines[line]
      for (const part of parts) {
        if (part.type === 'text') {
          const text = part.text ?? ''
          nodes.push(text)
          cursor += text.length
        } else {
          const start = cursor
          cursor +=
            part.type === IMAGE_REFERENCE_NODE
              ? imageMarker(part.attrs?.number).length
              : botMentionText(part.attrs).length
          nodes.push(
            <MobilePromptPill
              key={start}
              pill={{ kind: part.type ?? '', attrs: part.attrs ?? {}, selected: false }}
              bots={part.type === IMAGE_REFERENCE_NODE ? undefined : bots}
              colors={colors}
              t={t}
            />
          )
        }
      }
    }
    return nodes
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
        {draft(skill.length, preview.before.length)}
        <span style={{ color: colors.textMuted }}>{preview.text}</span>
        <span ref={heard} />
        {draft(heardEnd, full.length)}
      </div>
    </div>
  )
}
