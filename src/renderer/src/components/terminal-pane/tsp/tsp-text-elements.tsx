import { useMemo } from 'react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import {
  readArray,
  readBoolean,
  readEnum,
  readNumber,
  readRecord,
  readString,
  readText,
  readTone,
  spansToPlainText
} from '../../../../../shared/tsp/tsp-prop-readers'
import { cn } from '@/lib/class-names'
import { NativeChatMarkdown } from '@/components/native-chat/markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '@/components/native-chat/markdown/code/NativeChatCodeBlock'
import type { TspElementMap } from './tsp-element-types'
import { TspRichText } from './TspRichText'
import { TspAnsiText } from './TspAnsiText'
import { TSP_CODE_ELEMENTS } from './TspCodeElement'
import { tspComposerPartClass } from './tsp-composer-part-classes'
import { tspDiffRowsFromHunks, tspDiffRowsFromText } from './tsp-diff-rows'
import { tspWithContentKeys } from './tsp-content-keys'
import { tspStripGlyphs } from './tsp-named-icon'
import { useTspPreviewExpanded } from './use-tsp-disclosure'
import { TSP_TONE_TEXT_CLASS } from './tsp-tone-classes'
import { tspBoxDomProps, useTspBoxProps } from './use-tsp-box-props'

// omp roles whose text is display type rather than body copy.
const TEXT_ROLE_CLASS: Readonly<Record<string, string>> = {
  'omp.welcome.wordmark': 'text-xl font-semibold leading-tight text-chat-foreground-strong',
  'omp.welcome.version': 'text-xs',
  'omp.welcome.tip-text': 'text-sm text-chat-foreground-faint'
}

function TspTextElement({ node }: { node: TspDocNode }): React.JSX.Element | null {
  const box = useTspBoxProps(node)
  const spans = readText(node.props, 'spans')
  const shown = spans.length > 0 ? spans : readText(node.props, 'text')
  const wrap = readEnum(node.props, 'wrap', ['word', 'char', 'none'])
  const truncate = readEnum(node.props, 'truncate', ['end', 'start', 'middle'])
  const lines = readNumber(node.props, 'lines')
  const tone = readTone(node.props)
  const role = readString(node.props, 'role')
  // A cost readout before the first turn is only its icon: no figure, nothing to show.
  const costText = role === 'omp.composer.usage' || node.props.spend !== undefined
  const figure = spansToPlainText(shown)
    .replace(/[\u{E000}-\u{F8FF}\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/gu, '')
    .trim()
  if (costText && figure === '') {
    return null
  }
  const rich = (
    <TspRichText
      spans={shown}
      className={cn(
        wrap === 'none' && 'whitespace-pre',
        wrap === 'char' && '[overflow-wrap:anywhere]',
        truncate && 'whitespace-pre',
        truncate && truncate !== 'start' && 'block truncate'
      )}
    />
  )
  return (
    <span
      {...tspBoxDomProps(box)}
      // CSS cannot cut the middle: that cut falls back to the end one, with the whole text as tooltip.
      title={
        box.title ?? (truncate === 'middle' ? tspStripGlyphs(spansToPlainText(shown)) : undefined)
      }
      // A bare `·` joins terminal cells; rows may hide it next to an icon.
      data-tsp-separator={spansToPlainText(shown).trim() === '·' || undefined}
      className={cn(
        'min-w-0',
        tone && TSP_TONE_TEXT_CLASS[tone],
        role && TEXT_ROLE_CLASS[role],
        readString(node.props, 'measure') === 'prose' && 'max-w-[72ch]',
        box.clickable && 'cursor-pointer hover:text-chat-foreground-strong',
        tspComposerPartClass(node)
      )}
      style={
        lines
          ? {
              ...box.style,
              display: '-webkit-box',
              WebkitBoxOrient: 'vertical',
              WebkitLineClamp: lines,
              overflow: 'hidden'
            }
          : box.style
      }
    >
      {truncate === 'start' ? (
        // Right-to-left flow overflows and ellipsizes at the left; the text itself stays left-to-right.
        <span dir="rtl" className="block truncate whitespace-pre text-left">
          <span dir="ltr">{rich}</span>
        </span>
      ) : (
        rich
      )}
    </span>
  )
}

function TspMarkdownElement({ node }: { node: TspDocNode }): React.JSX.Element | null {
  const box = useTspBoxProps(node)
  const text = readString(node.props, 'text') ?? ''
  if (!text) {
    return null
  }
  return (
    <div {...tspBoxDomProps(box)} className="min-w-0 text-sm">
      <NativeChatMarkdown
        content={text}
        variant="document"
        streaming={readBoolean(node.props, 'stream') === true}
        renderCodeBlock={NativeChatCodeBlock}
        rowKey={node.id}
      />
    </div>
  )
}

/** KaTeX through the chat markdown's math pipeline. */
function TspMathElement({ node }: { node: TspDocNode }): React.JSX.Element | null {
  const text = readString(node.props, 'text')?.trim()
  if (!text) {
    return null
  }
  const display = readBoolean(node.props, 'display') === true
  return (
    <div
      data-tsp-id={node.id}
      data-tsp-kind="math"
      className={cn('min-w-0 text-sm', !display && 'inline-block')}
    >
      <NativeChatMarkdown content={display ? `$$\n${text}\n$$` : `$${text}$`} variant="document" />
    </div>
  )
}

function TspDiffElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const box = useTspBoxProps(node)
  const text = readString(node.props, 'text')
  const hunks = readArray(node.props, 'hunks')
  const rows = useMemo(
    () => (text !== undefined ? tspDiffRowsFromText(text) : tspDiffRowsFromHunks(hunks)),
    [text, hunks]
  )
  const wrap = readBoolean(node.props, 'wrap') !== false
  const numbered = rows.some((row) => row.kind !== 'gap' && row.line !== undefined)
  return (
    <div
      {...tspBoxDomProps(box)}
      dir="ltr"
      className={cn(
        'scrollbar-sleek min-w-0 max-w-full rounded-lg border border-chat-code-border bg-chat-code-surface py-1 font-mono text-chat-code leading-relaxed text-chat-foreground',
        !wrap && 'overflow-x-auto'
      )}
    >
      <div className={cn(!wrap && 'min-w-max')}>
        {tspWithContentKeys(rows, (entry) =>
          entry.kind === 'gap' ? 'gap' : `${entry.kind}:${entry.line ?? ''}:${entry.text}`
        ).map(({ item: row, key }) =>
          row.kind === 'gap' ? (
            <div key={key} aria-hidden className="px-3 text-chat-foreground-faint">
              ⋯
            </div>
          ) : (
            <div
              key={key}
              className={cn(
                'flex',
                row.kind === 'add' && 'bg-[var(--diff-added-background)] text-chat-diff-added',
                row.kind === 'del' && 'bg-[var(--diff-removed-background)] text-chat-diff-removed'
              )}
            >
              {numbered ? (
                <span
                  aria-hidden
                  className="w-10 shrink-0 select-none pr-2 text-right text-chat-foreground-faint"
                >
                  {row.line}
                </span>
              ) : null}
              <span
                aria-hidden
                className={cn('w-4 shrink-0 select-none text-center', !numbered && 'ml-1')}
              >
                {row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' '}
              </span>
              <span
                className={cn(
                  'min-w-0 flex-1 pr-3',
                  wrap ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'whitespace-pre'
                )}
              >
                {row.text}
              </span>
            </div>
          )
        )}
      </div>
    </div>
  )
}

function TspAnsiElement({ node }: { node: TspDocNode }): React.JSX.Element | null {
  const box = useTspBoxProps(node)
  const cardExpanded = useTspPreviewExpanded()
  const text = readString(node.props, 'text') ?? ''
  if (!text) {
    return null
  }
  const follow = readBoolean(node.props, 'follow') === true
  const preview = readRecord(node.props, 'preview')
  // An expanded tool card shows its output whole.
  const previewLines = preview && !cardExpanded ? readNumber(preview, 'lines') : undefined
  const clamped = previewLines !== undefined && text.split('\n').length > previewLines
  return (
    <pre
      {...tspBoxDomProps(box)}
      data-tsp-clamped={clamped || undefined}
      // Following output keeps its tail in view as it grows.
      ref={
        follow
          ? (element) => {
              if (element) {
                element.scrollTop = element.scrollHeight
              }
            }
          : undefined
      }
      className="scrollbar-sleek m-0 min-w-0 max-w-full overflow-auto whitespace-pre-wrap rounded-lg bg-chat-code-surface px-3 py-2 font-mono text-chat-code leading-normal text-chat-foreground [overflow-wrap:anywhere]"
      // A preview keeps the block to its first lines; the rest scrolls.
      style={
        previewLines ? { maxHeight: `calc(${previewLines}lh + 1rem)`, ...box.style } : box.style
      }
    >
      <TspAnsiText text={text} />
    </pre>
  )
}

export const TSP_TEXT_ELEMENTS: TspElementMap = {
  text: TspTextElement,
  md: TspMarkdownElement,
  math: TspMathElement,
  diff: TspDiffElement,
  ansi: TspAnsiElement,
  ...TSP_CODE_ELEMENTS
}
