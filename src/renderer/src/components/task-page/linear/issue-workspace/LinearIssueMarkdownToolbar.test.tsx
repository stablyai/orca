// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { LinearIssueMarkdownDescriptionEditor } from './LinearIssueMarkdownDescriptionEditor'

beforeEach(() => {
  vi.stubGlobal('api', {
    ui: { setMarkdownEditorFocused: vi.fn(), onRichMarkdownContextCommand: () => vi.fn() }
  })
  // Electron does not support window.prompt: it returns null without asking.
  vi.stubGlobal('prompt', () => null)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('links the selected text to the URL typed after pressing Link', async () => {
  const onChange = vi.fn()
  render(
    <TooltipProvider>
      <LinearIssueMarkdownDescriptionEditor
        value="See the docs"
        onChange={onChange}
        onSave={() => {}}
        density="page"
        disabled={false}
        submitShortcutLabel="Cmd+Enter"
      />
    </TooltipProvider>
  )
  const box = await screen.findByLabelText<HTMLElement & { editor: Editor }>('Issue description')
  act(() => {
    box.editor.commands.setTextSelection({ from: 9, to: 13 })
  })

  fireEvent.click(screen.getByRole('button', { name: 'Link' }))
  const url = await screen.findByLabelText('Link URL')
  fireEvent.change(url, { target: { value: 'https://example.com/docs' } })
  await act(async () => fireEvent.submit(url))

  expect(onChange).toHaveBeenLastCalledWith('See the [docs](https://example.com/docs)')
})
