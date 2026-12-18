// In-place source editing of a TSP `doc`: the one TSP text field that takes keys from xterm while it is open.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useTranslate } from '@/i18n/use-translate'
import { Textarea } from '@/components/ui/textarea'

/** omp's contract: `change` ~300 ms after typing pauses, and when editing ends. */
export const TSP_DOC_CHANGE_DEBOUNCE_MS = 300

type EditorState = {
  draft: string
  sent: string
  ended: boolean
  timer: number | undefined
  onChange: (text: string) => void
}

/** Sends the draft now if it differs from what was last sent. */
function flushEditorState(state: EditorState): void {
  window.clearTimeout(state.timer)
  state.timer = undefined
  if (state.draft !== state.sent) {
    state.sent = state.draft
    state.onChange(state.draft)
  }
}

export function TspDocEditor({
  initialText,
  caret,
  onChange,
  onEnd
}: {
  initialText: string
  caret: number
  /** The full new source, debounced; never the text last sent. */
  onChange: (text: string) => void
  /** Editing ended (Esc, Done, focus left the editor) with this text; its change was already sent. */
  onEnd: (text: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState(initialText)
  const containerRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const latest = useRef<EditorState>({
    draft: initialText,
    sent: initialText,
    ended: false,
    timer: undefined,
    onChange
  })
  useLayoutEffect(() => {
    latest.current.onChange = onChange
  }, [onChange])

  const flush = (): void => flushEditorState(latest.current)
  const end = (): void => {
    if (latest.current.ended) {
      return
    }
    latest.current.ended = true
    flush()
    onEnd(latest.current.draft)
  }

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    textarea?.focus({ preventScroll: true })
    textarea?.setSelectionRange(caret, caret)
  }, [caret])
  // Leaving without an end (the node went away) still delivers what was typed.
  useEffect(() => {
    const state = latest.current
    return () => {
      if (!state.ended) {
        flushEditorState(state)
      }
    }
  }, [])

  return (
    <div ref={containerRef} className="flex min-w-0 flex-col gap-2" data-tsp-doc-editor="">
      <Textarea
        ref={textareaRef}
        variant="code"
        aria-label={t('components.terminal-pane.tsp.doc.editDocument', 'Edit document')}
        spellCheck={false}
        value={draft}
        className="min-h-40 resize-none [field-sizing:content]"
        onChange={(event) => {
          const text = event.target.value
          setDraft(text)
          latest.current.draft = text
          window.clearTimeout(latest.current.timer)
          latest.current.timer = window.setTimeout(flush, TSP_DOC_CHANGE_DEBOUNCE_MS)
        }}
        onKeyDown={(event) => {
          // Keys typed here are the editor's alone; none may reach the pane's other handlers.
          event.stopPropagation()
          if (
            event.key === 'Escape' ||
            (event.key === 'Enter' && (event.metaKey || event.ctrlKey))
          ) {
            event.preventDefault()
            end()
          }
        }}
        onBlur={(event) => {
          // Switching windows keeps the editor; a press elsewhere in the app ends it.
          const next = event.relatedTarget
          if (
            !event.currentTarget.ownerDocument.hasFocus() ||
            (next instanceof Node && containerRef.current?.contains(next))
          ) {
            return
          }
          end()
        }}
      />
      <div className="flex justify-end">
        <Button size="xs" variant="secondary" onClick={end}>
          {t('components.terminal-pane.tsp.doc.done', 'Done')}
          <ShortcutKeyCombo keys={['Esc']} size="compact" />
        </Button>
      </div>
    </div>
  )
}
