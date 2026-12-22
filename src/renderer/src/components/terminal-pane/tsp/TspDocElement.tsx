// TSP `doc`: a Markdown document the user reads, comments on (select text) and edits in place (double-click), as omp's plan review.
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { MessageSquarePlus } from 'lucide-react'
import type { TspDocNode, TspPropBag } from '../../../../../shared/tsp/tsp-document-contract'
import {
  readBoolean,
  readNumber,
  readRecord,
  readString
} from '../../../../../shared/tsp/tsp-prop-readers'
import { NativeChatMarkdown } from '@/components/native-chat/markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '@/components/native-chat/markdown/code/NativeChatCodeBlock'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { TspElementMap } from './tsp-element-types'
import { useTspDispatch, useTspRenderContext } from './tsp-render-context'
import { tspBoxDomProps, useTspBoxProps } from './use-tsp-box-props'
import {
  readTspDocComments,
  tspDocAnchorRange,
  useTspDocHighlights,
  type TspDocAnchor,
  type TspDocComment
} from './tsp-doc-comments'
import { tspDocQuoteForRange, tspDocSourceOffsetAt, type TspDocQuote } from './tsp-doc-source-map'
import { TspDocCommentRail } from './TspDocCommentRail'
import { TspDocEditor } from './TspDocEditor'

const DRAFT_KEY = '\0draft'
const NO_ANCHORS: readonly TspDocAnchor[] = []

type TspDocSelection = TspDocQuote & { readonly top: number; readonly left: number }

/** The source quote of a still selection inside `root`, with where its end is drawn. */
function useTspDocSelection(
  root: RefObject<HTMLElement | null>,
  source: string,
  enabled: boolean
): [TspDocSelection | null, () => void] {
  const [selection, setSelection] = useState<TspDocSelection | null>(null)
  useEffect(() => {
    const element = root.current
    if (!enabled || !element) {
      setSelection(null)
      return
    }
    const ownerDocument = element.ownerDocument
    const selectedRange = (): Range | undefined => {
      const current = ownerDocument.getSelection()
      const range = current && !current.isCollapsed ? current.getRangeAt(0) : undefined
      return range && element.contains(range.commonAncestorContainer) ? range : undefined
    }
    // The selection is still once the press that made it is released.
    const onMouseUp = (): void => {
      const range = selectedRange()
      const quote = range ? tspDocQuoteForRange(element, source, range) : undefined
      if (!range || !quote) {
        setSelection(null)
        return
      }
      const end = range.getBoundingClientRect()
      const base = element.getBoundingClientRect()
      setSelection({ ...quote, top: end.bottom - base.top + 4, left: end.right - base.left })
    }
    const onSelectionChange = (): void => {
      if (!selectedRange()) {
        setSelection(null)
      }
    }
    element.addEventListener('mouseup', onMouseUp)
    ownerDocument.addEventListener('selectionchange', onSelectionChange)
    return () => {
      element.removeEventListener('mouseup', onMouseUp)
      ownerDocument.removeEventListener('selectionchange', onSelectionChange)
    }
  }, [root, source, enabled])
  return [selection, () => setSelection(null)]
}

/** `jump: {heading, n}` scrolls heading number `heading` (document order, all levels) to the top on each new `n`. */
function useTspDocJump(root: RefObject<HTMLElement | null>, props: TspPropBag): void {
  const jump = readRecord(props, 'jump')
  const heading = jump ? readNumber(jump, 'heading') : undefined
  const n = jump ? readNumber(jump, 'n') : undefined
  useEffect(() => {
    if (heading === undefined || n === undefined) {
      return
    }
    root.current
      ?.querySelectorAll('h1, h2, h3, h4, h5, h6')
      [heading]?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }, [root, heading, n])
}

function TspDocElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const t = useTranslate()
  const box = useTspBoxProps(node)
  const { readOnly } = useTspRenderContext()
  const dispatch = useTspDispatch()
  const source = readString(node.props, 'text') ?? ''
  // What the user last typed, until the program sends a new text.
  const [typed, setTyped] = useState<{ base: string; text: string } | null>(null)
  const text = typed && typed.base === source ? typed.text : source
  const canEdit = !readOnly && readBoolean(node.props, 'edit') === true
  const canComment = !readOnly && readBoolean(node.props, 'comment') === true
  const comments = useMemo(() => readTspDocComments(node.props, text), [node.props, text])
  const [editing, setEditing] = useState<{ caret: number; text: string } | null>(null)
  const [draft, setDraft] = useState<TspDocQuote | null>(null)
  const [hovered, setHovered] = useState<string | undefined>(undefined)
  const readerRef = useRef<HTMLDivElement>(null)
  const [selection, clearSelection] = useTspDocSelection(
    readerRef,
    text,
    canComment && !editing && !draft
  )
  const anchors = useMemo(() => {
    const placed: TspDocAnchor[] = comments.map((comment) => ({
      key: comment.id,
      at: comment.at,
      length: comment.quote.length
    }))
    return draft
      ? [...placed, { key: DRAFT_KEY, at: draft.at, length: draft.quote.length }]
      : placed
  }, [comments, draft])
  useTspDocHighlights(readerRef, text, editing ? NO_ANCHORS : anchors, draft ? DRAFT_KEY : hovered)
  useTspDocJump(readerRef, node.props)

  const startEditing = (event: React.MouseEvent): void => {
    const reader = readerRef.current
    if (!canEdit || !reader) {
      return
    }
    const ownerDocument = reader.ownerDocument
    const current = ownerDocument.getSelection()
    // The double-click selected the word under the pointer: the caret goes to its start.
    const range = current && current.rangeCount > 0 ? current.getRangeAt(0) : undefined
    const caret =
      range && reader.contains(range.startContainer)
        ? tspDocSourceOffsetAt(reader, text, range.startContainer, range.startOffset)
        : tspDocSourceOffsetAt(
            reader,
            text,
            event.target instanceof Node ? event.target : reader,
            0
          )
    current?.removeAllRanges()
    clearSelection()
    dispatch({ ev: 'editing', id: node.id, on: true })
    setEditing({ caret, text })
  }
  const endEditing = (final: string): void => {
    dispatch({ ev: 'editing', id: node.id, on: false })
    setTyped(final === source ? null : { base: source, text: final })
    setEditing(null)
  }
  const reveal = (comment: TspDocComment): void => {
    const reader = readerRef.current
    const range = reader
      ? tspDocAnchorRange(reader, text, { at: comment.at, length: comment.quote.length })
      : undefined
    range?.startContainer.parentElement?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  const railShown = !editing && (comments.length > 0 || draft !== null)
  return (
    <div {...tspBoxDomProps(box)} className="flex min-w-0 items-start gap-4">
      <div className="relative min-w-0 flex-1">
        {editing ? (
          <TspDocEditor
            initialText={editing.text}
            caret={editing.caret}
            onChange={(next) => dispatch({ ev: 'change', id: node.id, text: next })}
            onEnd={endEditing}
          />
        ) : (
          <div
            ref={readerRef}
            data-tsp-doc-reader=""
            className="min-w-0 text-sm"
            onDoubleClick={canEdit ? startEditing : undefined}
          >
            <NativeChatMarkdown
              content={text}
              variant="document"
              renderCodeBlock={NativeChatCodeBlock}
              rowKey={node.id}
              // Every text node keeps its source offset, so selections and comments map onto the source.
              fadeFrom={0}
              fadeAnimates={false}
            />
          </div>
        )}
        {selection && !editing ? (
          <Button
            size="xs"
            className="absolute z-10 -translate-x-full"
            style={{ top: selection.top, left: Math.max(selection.left, 96) }}
            onClick={() => {
              setDraft({ quote: selection.quote, at: selection.at })
              readerRef.current?.ownerDocument.getSelection()?.removeAllRanges()
              clearSelection()
            }}
          >
            <MessageSquarePlus />
            {t('components.terminal-pane.tsp.doc.comment', 'Comment')}
          </Button>
        ) : null}
      </div>
      {railShown ? (
        <TspDocCommentRail
          comments={comments}
          draftQuote={draft?.quote}
          activeId={hovered}
          editable={canComment}
          onHover={setHovered}
          onReveal={reveal}
          onCreate={(note) => {
            if (draft) {
              dispatch({ ev: 'comment', id: node.id, quote: draft.quote, at: draft.at, note })
            }
            setDraft(null)
          }}
          onCancelDraft={() => setDraft(null)}
          onSave={(comment, note) =>
            dispatch(
              note
                ? { ev: 'comment', id: node.id, comment, note }
                : { ev: 'uncomment', id: node.id, comment }
            )
          }
          onDelete={(comment) => dispatch({ ev: 'uncomment', id: node.id, comment })}
        />
      ) : null}
    </div>
  )
}

export const TSP_DOC_ELEMENTS: TspElementMap = { doc: TspDocElement }
