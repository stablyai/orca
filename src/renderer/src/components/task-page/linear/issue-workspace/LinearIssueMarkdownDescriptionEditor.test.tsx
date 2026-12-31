// @vitest-environment happy-dom
import { act, render } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { useState } from 'react'
import { expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { LinearIssueMarkdownDescriptionEditor } from './LinearIssueMarkdownDescriptionEditor'

it('never lets undo put discarded text back over what a colleague wrote', async () => {
  vi.stubGlobal('api', {
    ui: {
      setMarkdownEditorFocused: () => undefined,
      onRichMarkdownContextCommand: () => () => undefined
    }
  })
  const saves: string[] = []
  function Description() {
    const [value, setValue] = useState('first\n\nlast')
    return (
      <TooltipProvider>
        <LinearIssueMarkdownDescriptionEditor
          value={value}
          savedValue={value === 'first\n\nlast' ? value : 'first, theirs\n\nlast'}
          onChange={setValue}
          onSave={(text) => saves.push(text)}
          readTextRef={null}
          density="page"
          disabled={false}
          submitShortcutLabel=""
        />
      </TooltipProvider>
    )
  }
  const { container } = render(<Description />)
  const field = await vi.waitFor(() => {
    const element = container.querySelector<HTMLElement & { editor: Editor }>('.ProseMirror')
    expect(element).not.toBeNull()
    return element!
  })
  const { editor } = field
  act(() => field.focus())
  act(() => void editor.commands.insertContentAt(editor.state.doc.content.size - 1, ' mine'))
  expect(editor.getMarkdown()).toBe('first\n\nlast mine')
  act(() => {
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    )
  })
  act(() => field.focus())

  act(() => void editor.commands.undo())
  act(() => field.blur())

  expect(saves.at(-1)).toBe('first, theirs\n\nlast')
})
