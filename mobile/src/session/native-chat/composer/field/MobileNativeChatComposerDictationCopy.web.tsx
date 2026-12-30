import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { botMentionText } from '../../../../../../src/shared/native-chat/input/composer/dom/bot-mention'
import * as S from '../../../../components/composer-input/composer-input-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { mobileQuotePrefixes, QUOTE_BORDER } from './mobile-composer-quotes.web'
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
  styleQuotes: boolean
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
  const quotes = props.styleQuotes ? mobileQuotePrefixes(full) : undefined
  const rows: ReactNode[][] = [[]]
  let prefix = quotes?.get(0) ?? 0
  const newLine = () => {
    if (quotes?.size) {
      prefix = quotes.get(rows.length) ?? 0
      rows.push([])
    } else {
      rows[0].push('\n')
    }
  }
  // A marker can straddle the draft and the live transcript.
  const visibleText = (text: string) => {
    const visible = text.slice(prefix)
    prefix = Math.max(0, prefix - text.length)
    return visible
  }
  if (skill) {
    rows[0].push(
      <span
        key="skill"
        style={{ color: colors.skillToken, backgroundColor: colors.skillTokenSurface }}
      >
        {skill}
      </span>
    )
  }
  const draft = (from: number, to: number): void => {
    if (from >= to) {
      return
    }
    const lines = promptLinesIn(full, imageCount, from, to, markers)
    let cursor = from
    for (let line = 0; line < lines.length; line++) {
      if (line > 0) {
        newLine()
        cursor += 1
      }
      const nodes = rows[rows.length - 1]
      const parts = lines[line]
      for (const part of parts) {
        if (part.type === 'text') {
          const text = part.text ?? ''
          nodes.push(visibleText(text))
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
  }
  draft(skill.length, preview.before.length)
  const speech = quotes?.size ? preview.text.split('\n') : [preview.text]
  for (const [index, text] of speech.entries()) {
    if (index > 0) {
      newLine()
    }
    rows[rows.length - 1].push(
      <span key="dictation" style={{ color: colors.textMuted }}>
        {visibleText(text)}
      </span>
    )
  }
  rows[rows.length - 1].push(<span key="heard" ref={heard} />)
  draft(heardEnd, full.length)
  const quoteStyle = {
    '--mobile-quote-rule': colors.markdownRule,
    borderInlineStart: QUOTE_BORDER,
    paddingInlineStart: spacing.md,
    color: colors.textSecondary
  }
  return (
    <div
      ref={frame}
      aria-hidden
      style={{ gridArea: '1 / 1', overflow: 'hidden', maxHeight, pointerEvents: 'none' }}
    >
      <div style={{ ...FIELD_TEXT_STYLE, position: 'relative', color: colors.textPrimary }}>
        {quotes?.size
          ? rows.map((row, index) => (
              <div
                key={index}
                style={{ minHeight: S.COMPOSER_LINE_HEIGHT, ...(quotes.has(index) && quoteStyle) }}
              >
                {row}
              </div>
            ))
          : rows[0]}
      </div>
    </div>
  )
}
