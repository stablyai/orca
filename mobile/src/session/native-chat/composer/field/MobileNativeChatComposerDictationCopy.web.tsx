import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import * as S from '../../../../components/composer-input/composer-input-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { draftMarkdown, MARKDOWN_PILL } from './mobile-composer-markdown-lines'
import { MobilePromptPill } from './MobileBotMentionPill.web'
import {
  IMAGE_REFERENCE_NODE,
  imageMarkersAt,
  promptLinesIn,
  type ImageMarkerSpan
} from './mobile-bot-prompt-lines'
import type { MobileNativeChatComposerFieldProps } from './mobile-native-chat-composer-field-skill'

const EMPTY_MARKERS: readonly ImageMarkerSpan[] = []
type PromptLines = ReturnType<typeof promptLinesIn>

// Match the editor's one position per pill without tokenizing live speech.
function markdownText(lines: PromptLines): string {
  return lines.map((line) => line.map((part) => part.text ?? MARKDOWN_PILL).join('')).join('\n')
}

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
  styleMarkdown: boolean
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
  const before = promptLinesIn(full, imageCount, skill.length, preview.before.length, markers)
  const after = promptLinesIn(full, imageCount, heardEnd, full.length, markers)
  const styles = props.styleMarkdown
    ? draftMarkdown(skill + markdownText(before) + preview.text + markdownText(after)).lines
    : undefined
  const rows: ReactNode[][] = [[]]
  let column = skill.length
  const newLine = () => {
    column = 0
    if (styles?.size) {
      rows.push([])
    } else {
      rows[0].push('\n')
    }
  }
  // A styled run can straddle the draft, a pill and the live transcript.
  const visibleText = (text: string): ReactNode => {
    const runs = styles?.get(rows.length - 1)?.runs
    const start = column
    column += text.length
    if (!text || !runs?.length) {
      return text
    }
    const parts: ReactNode[] = []
    let offset = 0
    for (const run of runs) {
      if (run.to <= start || run.from >= column) {
        continue
      }
      const from = Math.max(0, run.from - start)
      const to = Math.min(text.length, run.to - start)
      parts.push(text.slice(offset, from))
      const hidden = run.className === 'mc-md-marker' || run.className === 'mc-md-blank'
      const continued = run.from < start
      const repeatedIcon =
        continued && (run.className === 'mc-md-task' || run.className === 'mc-md-checked')
      if (!hidden && !repeatedIcon) {
        parts.push(
          <span
            key={from}
            className={run.className}
            data-continues-before={continued || undefined}
            data-continues-after={run.to > column || undefined}
          >
            {text.slice(from, to)}
          </span>
        )
      }
      offset = to
    }
    parts.push(text.slice(offset))
    return parts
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
  const draft = (lines: PromptLines): void => {
    for (let line = 0; line < lines.length; line++) {
      if (line > 0) {
        newLine()
      }
      const nodes = rows[rows.length - 1]
      const parts = lines[line]
      for (const part of parts) {
        if (part.type === 'text') {
          nodes.push(visibleText(part.text ?? ''))
        } else {
          column += 1
          nodes.push(
            <MobilePromptPill
              key={nodes.length}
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
  draft(before)
  const speech = styles?.size ? preview.text.split('\n') : [preview.text]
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
  draft(after)
  return (
    <div
      ref={frame}
      aria-hidden
      style={{ gridArea: '1 / 1', overflow: 'hidden', maxHeight, pointerEvents: 'none' }}
    >
      <div style={{ ...FIELD_TEXT_STYLE, position: 'relative', color: colors.textPrimary }}>
        {styles?.size
          ? rows.map((row, index) => (
              <div
                key={index}
                className={'mc-md-line ' + (styles.get(index)?.className ?? '')}
                style={{ minHeight: S.COMPOSER_LINE_HEIGHT }}
              >
                {row}
              </div>
            ))
          : rows[0]}
      </div>
    </div>
  )
}
