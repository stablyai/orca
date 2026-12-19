// `code`: a highlighted block with an optional gutter, marked lines, folds and a preview clamp.
import { useMemo, useState } from 'react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import {
  isTspRecord,
  readArray,
  readBoolean,
  readNumber,
  readRecord,
  readString,
  readTone
} from '../../../../../shared/tsp/tsp-prop-readers'
import { cn } from '@/lib/class-names'
import {
  NativeChatHighlightedCode,
  NativeChatHighlightedLine
} from '@/components/native-chat/markdown/code/NativeChatHighlightedCode'
import { useHighlightedSyntax } from '@/lib/syntax-highlighting/use-highlighted-syntax'
import type { SyntaxLine } from '@/lib/syntax-highlighting/incremental-syntax-tokenizer'
import { NativeChatCopyButton } from '@/components/native-chat/messages/actions/NativeChatCopyButton'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { keepTerminalFocus } from './tsp-click-action'
import { useTspPreviewExpanded } from './use-tsp-disclosure'
import { TSP_TONE_DOT_CLASS } from './tsp-tone-classes'
import { tspBoxDomProps, useTspBoxProps } from './use-tsp-box-props'
import { useTranslate } from '@/i18n/use-translate'

type CodeFold = { from: number; to: number; label?: string; open: boolean }
type CodePiece =
  | { kind: 'lines'; first: number; numbers: number[]; text: string }
  | { kind: 'fold'; fold: CodeFold }

/** The language to highlight with: `lang`, else what `path` implies. */
export function tspCodeLanguage(
  lang: string | undefined,
  path: string | undefined
): string | undefined {
  if (lang) {
    return lang
  }
  if (!path) {
    return undefined
  }
  const detected = detectLanguage(path)
  return detected === 'plaintext' ? undefined : detected
}

function lineNumbers(node: TspDocNode, count: number): number[] {
  const nums = readArray(node.props, 'nums').filter(
    (value): value is number => typeof value === 'number' && Number.isFinite(value)
  )
  if (
    nums.length === count &&
    nums.every((value, index) => index === 0 || value > nums[index - 1])
  ) {
    return nums
  }
  const start = readNumber(node.props, 'start') ?? 1
  return Array.from({ length: count }, (_, index) => start + index)
}

function readFolds(node: TspDocNode): CodeFold[] {
  return readArray(node.props, 'folds').flatMap((entry) => {
    if (!isTspRecord(entry)) {
      return []
    }
    const from = readNumber(entry, 'from')
    const to = readNumber(entry, 'to')
    return from !== undefined && to !== undefined && to >= from
      ? [{ from, to, label: readString(entry, 'label'), open: readBoolean(entry, 'open') === true }]
      : []
  })
}

/** Splits lines into runs drawn as code and folds drawn as one row each. */
function codePieces(
  lines: readonly string[],
  numbers: readonly number[],
  folds: readonly CodeFold[],
  opened: ReadonlySet<number>
): CodePiece[] {
  const pieces: CodePiece[] = []
  let run: { first: number; numbers: number[]; lines: string[] } | null = null
  const flush = (): void => {
    if (run) {
      pieces.push({
        kind: 'lines',
        first: run.first,
        numbers: run.numbers,
        text: run.lines.join('\n')
      })
      run = null
    }
  }
  // The closed fold the previous line sat in; `nums` may skip a fold's `from` line.
  let inside: CodeFold | undefined
  for (let index = 0; index < lines.length; index++) {
    const number = numbers[index]
    const fold = folds.find((candidate) => number >= candidate.from && number <= candidate.to)
    if (fold && !fold.open && !opened.has(fold.from)) {
      if (fold !== inside) {
        flush()
        pieces.push({ kind: 'fold', fold })
      }
      inside = fold
      continue
    }
    inside = undefined
    run ??= { first: index, numbers: [], lines: [] }
    run.numbers.push(number)
    run.lines.push(lines[index])
  }
  flush()
  return pieces
}

function markTones(node: TspDocNode): Map<number, string> {
  const tones = new Map<number, string>()
  for (const entry of readArray(node.props, 'marks')) {
    if (!isTspRecord(entry)) {
      continue
    }
    const line = readNumber(entry, 'line')
    if (line !== undefined) {
      tones.set(line, TSP_TONE_DOT_CLASS[readTone(entry) ?? 'accent'])
    }
  }
  return tones
}

function CodeLineNumber({
  number,
  width,
  mark
}: {
  number: number
  width: string
  mark: string | undefined
}): React.JSX.Element {
  return (
    <div className="relative" style={{ minWidth: width }}>
      {mark ? (
        <span className={cn('absolute -left-2.5 top-0.5 bottom-0.5 w-0.5 rounded-full', mark)} />
      ) : null}
      {number}
    </div>
  )
}

const GUTTER_CLASS =
  'sticky left-0 shrink-0 select-none bg-chat-code-surface pl-3 pr-3 text-right text-chat-foreground-faint'
const WRAPPED_PRE_CLASS = 'm-0 min-w-0 flex-1 pr-3 whitespace-pre-wrap [overflow-wrap:anywhere]'

type NumberedRunProps = {
  text: string
  numbers: readonly number[]
  width: string
  marks: ReadonlyMap<number, string>
}

/** A wrapping run with a gutter: one row per source line, so a wrapped line keeps its number beside it. */
function WrappedNumberedRun({
  highlighted,
  ...run
}: NumberedRunProps & { highlighted?: readonly SyntaxLine[] }): React.JSX.Element {
  return (
    <div className="min-w-0">
      {run.text.split('\n').map((line, index) => (
        <div key={run.numbers[index]} className="flex">
          <div aria-hidden className={GUTTER_CLASS}>
            <CodeLineNumber
              number={run.numbers[index]}
              width={run.width}
              mark={run.marks.get(run.numbers[index])}
            />
          </div>
          <pre className={WRAPPED_PRE_CLASS}>
            <code>
              {highlighted?.[index] ? (
                <>
                  <NativeChatHighlightedLine line={highlighted[index]} />
                  {/* The highlighter caps its input, so the last tokenized line may end early. */}
                  {line.slice(
                    highlighted[index].tokens.reduce(
                      (length, token) => length + token.content.length,
                      0
                    )
                  )}
                </>
              ) : (
                line
              )}
            </code>
          </pre>
        </div>
      ))}
    </div>
  )
}

/** Highlights the run as a whole, then lays its lines out row by row. */
function HighlightedWrappedNumberedRun({
  language,
  ...run
}: NumberedRunProps & { language: string }): React.JSX.Element {
  const progress = useHighlightedSyntax(run.text, language)
  return <WrappedNumberedRun {...run} highlighted={progress?.lines} />
}

function TspCodeElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const t = useTranslate()
  const box = useTspBoxProps(node)
  const text = readString(node.props, 'text') ?? ''
  const path = readString(node.props, 'path')
  const language = tspCodeLanguage(readString(node.props, 'lang'), path)
  const wrap = readBoolean(node.props, 'wrap') === true
  const folds = useMemo(() => readFolds(node), [node])
  // Folds the user opened; folds sent with `open` draw open on their own, whenever they arrive.
  const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set())
  const [expanded, setExpanded] = useState(false)
  const lines = useMemo(() => text.replace(/\n$/, '').split('\n'), [text])
  const numbers = useMemo(() => lineNumbers(node, lines.length), [node, lines.length])
  const marks = useMemo(() => markTones(node), [node])
  const gutter =
    readBoolean(node.props, 'numbers') === true ||
    readArray(node.props, 'nums').length > 0 ||
    marks.size > 0
  const previewLines = readNumber(readRecord(node.props, 'preview') ?? {}, 'lines')
  // An expanded tool card shows its body whole.
  const cardExpanded = useTspPreviewExpanded()
  const clamped =
    !expanded && !cardExpanded && previewLines !== undefined && lines.length > previewLines
  const shown = clamped ? lines.slice(0, previewLines) : lines
  const pieces = codePieces(shown, numbers, folds, opened)
  const width = `${String(numbers.at(-1) ?? 1).length}ch`
  return (
    <div
      {...tspBoxDomProps(box)}
      dir="ltr"
      // Tells an enclosing tool card its body is cut off.
      data-tsp-clamped={clamped || undefined}
      className="group/code relative min-w-0 max-w-full overflow-hidden rounded-lg border border-chat-code-border bg-chat-code-surface"
    >
      {path ? (
        <div className="flex h-7 items-center px-3 font-mono text-xs text-chat-foreground-faint">
          <span className="truncate">{path}</span>
        </div>
      ) : null}
      <div
        className={cn(
          'scrollbar-sleek font-mono text-chat-code leading-relaxed text-chat-code-foreground',
          path ? 'pt-0.5 pb-2.5' : 'py-2.5',
          !wrap && 'overflow-x-auto'
        )}
      >
        {pieces.map((piece) =>
          piece.kind === 'fold' ? (
            <button
              key={`fold:${piece.fold.from}`}
              type="button"
              onMouseDown={keepTerminalFocus}
              onClick={() => setOpened((prev) => new Set(prev).add(piece.fold.from))}
              className="block w-full px-3 text-left text-chat-foreground-faint hover:bg-accent/20"
            >
              {piece.fold.label ??
                (piece.fold.from === piece.fold.to
                  ? t('components.terminal-pane.tsp.code.foldLine', '… [line {{line}}]', {
                      line: piece.fold.from
                    })
                  : t('components.terminal-pane.tsp.code.foldLines', '… [lines {{from}}-{{to}}]', {
                      from: piece.fold.from,
                      to: piece.fold.to
                    }))}
            </button>
          ) : wrap && gutter ? (
            language ? (
              <HighlightedWrappedNumberedRun
                key={`lines:${piece.first}`}
                language={language}
                text={piece.text}
                numbers={piece.numbers}
                width={width}
                marks={marks}
              />
            ) : (
              <WrappedNumberedRun
                key={`lines:${piece.first}`}
                text={piece.text}
                numbers={piece.numbers}
                width={width}
                marks={marks}
              />
            )
          ) : (
            <div
              key={`lines:${piece.first}`}
              className={cn('flex', wrap ? 'min-w-0' : 'min-w-max')}
            >
              {gutter ? (
                <div aria-hidden className={GUTTER_CLASS}>
                  {piece.numbers.map((number) => (
                    <CodeLineNumber
                      key={number}
                      number={number}
                      width={width}
                      mark={marks.get(number)}
                    />
                  ))}
                </div>
              ) : null}
              <pre
                className={cn(
                  'm-0 min-w-0 flex-1 pr-3',
                  !gutter && 'pl-3',
                  wrap ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'whitespace-pre'
                )}
              >
                <code>
                  {language ? (
                    <NativeChatHighlightedCode code={piece.text} language={language} />
                  ) : (
                    piece.text
                  )}
                </code>
              </pre>
            </div>
          )
        )}
        {clamped ? (
          <button
            type="button"
            onMouseDown={keepTerminalFocus}
            onClick={() => setExpanded(true)}
            className="mt-1 px-3 font-sans text-xs text-chat-foreground-faint hover:text-chat-foreground-strong"
          >
            {t('components.terminal-pane.tsp.moreLines', '{{count}} more lines', {
              count: lines.length - shown.length,
              defaultValue_one: '{{count}} more line'
            })}
          </button>
        ) : null}
      </div>
      {text ? (
        <div className="absolute right-1.5 top-1.5 opacity-0 transition-opacity group-hover/code:opacity-100 motion-reduce:transition-none">
          <NativeChatCopyButton platformLineEndings text={text} />
        </div>
      ) : null}
    </div>
  )
}

export const TSP_CODE_ELEMENTS = { code: TspCodeElement }
