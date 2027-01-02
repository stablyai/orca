import { useEffect, useState, type JSX } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from '@tiptap/core'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { setTaskSymbol } from './rich-markdown-task-state'

type TaskMenuTarget = { item: HTMLElement; marker: string; x: number; y: number }

export function RichMarkdownTaskMenu({ editor }: { editor: Editor | null }): JSX.Element | null {
  const t = useTranslate()
  const [target, setTarget] = useState<TaskMenuTarget | null>(null)
  useEffect(() => {
    if (!editor) {
      return
    }
    const root = editor.view.dom
    const open = (event: MouseEvent) => {
      const item =
        event.target instanceof Element
          ? event.target.closest('li[data-checked] > label')?.parentElement
          : null
      if (!editor.isEditable || !item) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      const marker = item.dataset.taskMarker ?? (item.dataset.checked === 'true' ? 'x' : ' ')
      setTarget({ item, marker, x: event.clientX, y: event.clientY })
    }
    root.addEventListener('contextmenu', open, true)
    return () => root.removeEventListener('contextmenu', open, true)
  }, [editor])
  if (!target || !editor) {
    return null
  }
  return createPortal(
    <DropdownMenu
      open
      modal={false}
      onOpenChange={(open) => {
        if (!open) {
          setTarget(null)
        }
      }}
    >
      <DropdownMenuTrigger asChild>
        <span
          aria-hidden
          className="pointer-events-none fixed"
          style={{ left: target.x, top: target.y }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        onCloseAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={() => editor.commands.focus(null, { scrollIntoView: false })}
      >
        <DropdownMenuRadioGroup
          value={target.marker}
          onValueChange={(marker) => setTaskSymbol(editor, target.item, marker)}
        >
          <DropdownMenuRadioItem value=" ">
            {t('editor.taskState.open', 'Open')}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="/">
            {t('editor.taskState.inProgress', 'In progress')}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="x">
            {t('editor.taskState.done', 'Done')}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="-">
            {t('editor.taskState.cancelled', 'Cancelled')}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>,
    document.body
  )
}
