// `editor` / `input`: display-only drafts; keys stay raw PTY input, so the program owns text, caret and selection.
import { useLayoutEffect, useMemo, useRef } from 'react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import {
  readBoolean,
  readNumber,
  readString,
  readText,
  spansToPlainText
} from '../../../../../shared/tsp/tsp-prop-readers'
import { cn } from '@/lib/class-names'
import { TspRichText } from './TspRichText'
import { keepTerminalFocus } from './tsp-click-action'
import {
  buildTspEditorRuns,
  buildTspEditorSegments,
  readTspEditorDecor
} from './tsp-editor-segments'
import { useTspDispatch, useTspFocusId } from './tsp-render-context'
import { tspSpanTokenClasses } from './tsp-tone-classes'

// One `leading-5` line; `maxLines` caps the draft at that many before it scrolls.
const LINE_REM = 1.25

export function TspEditorCaret(): React.JSX.Element {
  return (
    <span data-tsp-caret="" className="relative inline-block h-[1lh] w-0 align-top">
      <span className="animate-cmd-j-tip-caret absolute inset-y-0.5 -left-px w-0.5 rounded-full bg-chat-foreground-strong" />
    </span>
  )
}

/** Scrolls `containerRef` just enough to keep its caret in view when the text or cursor moves it. */
function useCaretInView(
  containerRef: React.RefObject<HTMLDivElement | null>,
  text: string,
  cursor: number | undefined,
  showCaret: boolean
): void {
  useLayoutEffect(() => {
    if (!showCaret) {
      return
    }
    const box = containerRef.current
    const caret = box?.querySelector('[data-tsp-caret]')
    if (!box || !caret) {
      return
    }
    const boxRect = box.getBoundingClientRect()
    const caretRect = caret.getBoundingClientRect()
    if (caretRect.top < boxRect.top) {
      box.scrollTop -= boxRect.top - caretRect.top
    } else if (caretRect.bottom > boxRect.bottom) {
      box.scrollTop += caretRect.bottom - boxRect.bottom
    }
    if (caretRect.left < boxRect.left) {
      box.scrollLeft -= boxRect.left - caretRect.left
    } else if (caretRect.right > boxRect.right) {
      box.scrollLeft += caretRect.right - boxRect.right + 2
    }
  }, [containerRef, text, cursor, showCaret])
}

function TspEditorView({
  node,
  singleLine
}: {
  node: TspDocNode
  singleLine: boolean
}): React.JSX.Element {
  const { props } = node
  const dispatch = useTspDispatch()
  const focused = useTspFocusId() === node.id
  const bodyRef = useRef<HTMLDivElement>(null)
  const text = readString(props, 'text') ?? ''
  const cursor = readNumber(props, 'cursor')
  const anchor = readNumber(props, 'anchor')
  const readonly = readBoolean(props, 'readonly') === true
  const showCaret = focused && !readonly
  const maxLines = singleLine ? 1 : readNumber(props, 'maxLines')
  const lang = readString(props, 'lang')
  const mode = readString(props, 'mode')
  const ghost = readString(props, 'ghost')
  const prompt = readText(props, 'prompt')
  const placeholder = readText(props, 'placeholder')
  const title = readString(props, 'title')
  // Placeholder text drawn inside a `div` does not name it; `title` already does.
  const label =
    readString(props, 'aria') ?? (title ? undefined : spansToPlainText(placeholder) || undefined)
  // Coverage depends only on text and decorations; a cursor or selection move only re-splits it.
  const runs = useMemo(
    () => buildTspEditorRuns(text, readTspEditorDecor(props.decor)),
    [text, props.decor]
  )
  const segments = useMemo(
    () => buildTspEditorSegments({ text, runs, cursor, anchor, showCaret }),
    [text, runs, cursor, anchor, showCaret]
  )
  useCaretInView(bodyRef, text, cursor, showCaret)

  return (
    <div
      role="textbox"
      aria-multiline={!singleLine}
      aria-readonly={readonly}
      aria-label={label}
      title={title}
      data-tsp-id={node.id}
      data-tsp-kind={node.kind}
      data-focused={focused || undefined}
      className={cn(
        'flex w-full min-w-0 flex-1 items-start gap-1.5 text-sm leading-5 text-chat-foreground',
        !focused && !readonly && 'cursor-text',
        readonly && 'text-muted-foreground',
        // An `input` reads as a form field; the composer's `editor` sits bare in its card.
        singleLine &&
          'min-h-8 items-center rounded-md border border-input px-2.5 py-1 shadow-xs transition-colors',
        singleLine && focused && 'border-ring'
      )}
      onMouseDown={keepTerminalFocus}
      onClick={() => {
        if (!focused && !readonly) {
          dispatch({ ev: 'focus', id: node.id })
        }
      }}
    >
      {prompt.length > 0 ? (
        <TspRichText spans={prompt} className="shrink-0 text-muted-foreground" />
      ) : null}
      <div
        ref={bodyRef}
        className={cn(
          'min-w-0 flex-1',
          singleLine
            ? 'overflow-x-auto overflow-y-hidden whitespace-pre [scrollbar-width:none]'
            : 'scrollbar-sleek overflow-y-auto break-words whitespace-pre-wrap',
          lang && 'font-mono text-chat-code'
        )}
        style={maxLines ? { maxHeight: `${maxLines * LINE_REM}rem` } : undefined}
      >
        {segments.map((segment, index) =>
          segment.type === 'caret' ? (
            <span key="caret">
              <TspEditorCaret />
              {ghost ? <span className="text-chat-foreground-faint">{ghost}</span> : null}
            </span>
          ) : (
            <span
              key={index}
              data-selected={segment.selected || undefined}
              className={cn(
                tspSpanTokenClasses(segment.tokens),
                segment.fx === 'shimmer' && 'animate-pulse motion-reduce:animate-none',
                segment.selected &&
                  'rounded-[2px] bg-[var(--chat-selection-surface,var(--accent))] text-foreground'
              )}
            >
              {segment.text}
            </span>
          )
        )}
        {text.length === 0 && placeholder.length > 0 ? (
          <TspRichText
            spans={placeholder}
            className="pointer-events-none text-chat-foreground-faint"
          />
        ) : null}
        {/* A trailing newline needs a line box under it to hold the caret. */}
        {text.endsWith('\n') ? '\u200b' : null}
      </div>
      {mode ? (
        <span className="shrink-0 self-center rounded-sm bg-muted px-1 font-mono text-3xs font-semibold tracking-wider text-muted-foreground uppercase">
          {mode}
        </span>
      ) : null}
    </div>
  )
}

export function TspEditorElement({ node }: { node: TspDocNode }): React.JSX.Element {
  return <TspEditorView node={node} singleLine={false} />
}

export function TspInputElement({ node }: { node: TspDocNode }): React.JSX.Element {
  return <TspEditorView node={node} singleLine />
}
