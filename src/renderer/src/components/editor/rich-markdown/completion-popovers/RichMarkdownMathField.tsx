import { useEffect, useState } from 'react'
import type { Editor, EditorEvents } from '@tiptap/react'
import { Mark, type Node } from '@tiptap/pm/model'
import { NodeSelection, Selection } from '@tiptap/pm/state'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import {
  EDIT_MATH_META,
  editMathFrom,
  tokenizeRichMarkdownInlineMath
} from '../schema/rich-markdown-inline-math'
import { RichMarkdownCompletionPopover } from './RichMarkdownCompletionPopover'

/** `before` and `after` are the text that touches the formula in the saved file. */
type MathTarget = { inline: boolean; latex: string; pos: number; before: string; after: string }

function selectedMath(editor: Editor): MathTarget | null {
  const { selection } = editor.state
  if (!editor.isEditable || !(selection instanceof NodeSelection)) {
    return null
  }
  const { attrs, marks, type } = selection.node
  if (type.name !== 'inlineMath' && type.name !== 'blockMath') {
    return null
  }
  const textOf = (node: Node | null): string =>
    node?.text && Mark.sameSet(node.marks, marks) ? node.text : ''
  return {
    inline: type.name === 'inlineMath',
    latex: String(attrs.latex),
    pos: selection.from,
    before: textOf(selection.$from.nodeBefore),
    after: textOf(selection.$to.nodeAfter)
  }
}

/** Whether the saved formula reads back as this formula. */
function canSave({ inline, latex, before, after }: MathTarget): boolean {
  return inline
    ? // A literal `$` before the formula is saved as an escape.
      tokenizeRichMarkdownInlineMath(`$${latex}$${after}`, [{ type: 'escape', raw: before }])
        ?.latex === latex
    : latex.trim() !== '' && !latex.includes('$')
}

/** A field for the LaTeX of a formula, opened by a click on it or by inserting one. */
export function RichMarkdownMathField({
  editor,
  rootElement
}: {
  editor: Editor | null
  rootElement: HTMLElement | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const [target, setTarget] = useState<MathTarget | null>(null)

  useEffect(() => {
    if (!editor || !rootElement) {
      return
    }
    const onClick = (event: MouseEvent): void => {
      if (
        event.target instanceof Element &&
        event.target.closest('.tiptap-mathematics-render--editable')
      ) {
        setTarget(selectedMath(editor))
      }
    }
    const onTransaction = ({ transaction }: EditorEvents['transaction']): void => {
      if (transaction.getMeta(EDIT_MATH_META)) {
        setTarget(selectedMath(editor))
      } else if (transaction.docChanged) {
        // The position may now belong to another formula.
        setTarget(null)
      }
    }
    rootElement.addEventListener('click', onClick)
    editor.on('transaction', onTransaction)
    return () => {
      rootElement.removeEventListener('click', onClick)
      editor.off('transaction', onTransaction)
    }
  }, [editor, rootElement])

  if (!editor || !target) {
    return null
  }
  const { inline, pos } = target
  const label = inline
    ? t('auto.components.editor.rich.markdown.slash.commands.2bf5544faf', 'Inline Math')
    : t('auto.components.editor.rich.markdown.slash.commands.6993a38ad1', 'Math Block')

  const changeLatex = (value: string): void => {
    const next = { ...target, latex: inline ? value.replaceAll('\n', ' ') : value }
    setTarget(next)
    if (canSave(next)) {
      const options = { latex: next.latex, pos }
      const chain = editor.chain()
      const updated = inline ? chain.updateInlineMath(options) : chain.updateBlockMath(options)
      updated.command(editMathFrom(inline ? 'inlineMath' : 'blockMath', pos)).run()
    }
  }

  const backToText = (): void => {
    setTarget(null)
    const { doc, tr } = editor.state
    const after = Math.min(pos + 1, doc.content.size)
    editor.view.dispatch(tr.setSelection(Selection.near(doc.resolve(after))))
    editor.view.focus()
  }

  return (
    <RichMarkdownCompletionPopover
      editor={editor}
      position={pos + 1}
      onClose={backToText}
      className="w-80 p-2"
      role="dialog"
      ariaLabel={label}
    >
      <Textarea
        key={pos}
        autoFocus
        variant="composite"
        className="min-h-10"
        aria-label={label}
        aria-invalid={!canSave(target)}
        value={target.latex}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => changeLatex(event.target.value)}
        onBlur={() => setTarget(null)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            event.stopPropagation()
            backToText()
          }
        }}
      />
    </RichMarkdownCompletionPopover>
  )
}
