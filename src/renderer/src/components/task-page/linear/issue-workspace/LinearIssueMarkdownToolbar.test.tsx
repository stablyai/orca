// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

function renderDescription(disabled = false) {
  const onChange = vi.fn()
  const element = (isDisabled: boolean) => (
    <TooltipProvider>
      <LinearIssueMarkdownDescriptionEditor
        value="See the docs"
        onChange={onChange}
        onSave={() => {}}
        density="page"
        disabled={isDisabled}
        submitShortcutLabel="Cmd+Enter"
      />
    </TooltipProvider>
  )
  const view = render(element(disabled))
  return { onChange, setDisabled: (next: boolean) => view.rerender(element(next)) }
}

/** Selects "docs", presses Link and types a URL; returns the URL field. */
async function typeLinkForDocs(): Promise<{
  box: HTMLElement & { editor: Editor }
  url: HTMLElement
}> {
  const box = await screen.findByLabelText<HTMLElement & { editor: Editor }>('Issue description')
  act(() => {
    box.editor.commands.setTextSelection({ from: 9, to: 13 })
  })
  fireEvent.click(screen.getByRole('button', { name: 'Link' }))
  const url = await screen.findByLabelText('Link URL')
  fireEvent.change(url, { target: { value: 'https://example.com/docs' } })
  return { box, url }
}

it('links the selected text to the URL typed after pressing Link', async () => {
  const { onChange } = renderDescription()
  const { url } = await typeLinkForDocs()
  await act(async () => fireEvent.submit(url))

  expect(onChange).toHaveBeenLastCalledWith('See the [docs](https://example.com/docs)')
})

it('returns focus to the description when the URL field is closed with Escape', async () => {
  renderDescription()
  const { box, url } = await typeLinkForDocs()
  await act(async () => fireEvent.keyDown(url, { key: 'Escape' }))

  expect(screen.queryByLabelText('Link URL')).toBeNull()
  await waitFor(() => expect(box.contains(document.activeElement)).toBe(true))
})

it('keeps the typed URL while the description is saving, and links once it is done', async () => {
  const { onChange, setDisabled } = renderDescription()
  const { url } = await typeLinkForDocs()
  setDisabled(true)
  await act(async () => fireEvent.submit(url))
  expect(screen.getByLabelText<HTMLInputElement>('Link URL').value).toBe('https://example.com/docs')

  setDisabled(false)
  await act(async () => fireEvent.submit(screen.getByLabelText('Link URL')))
  expect(onChange).toHaveBeenLastCalledWith('See the [docs](https://example.com/docs)')
})

it('does not link other text when the description is replaced while the URL field is open', async () => {
  const { onChange } = renderDescription()
  const { box, url } = await typeLinkForDocs()
  act(() => {
    box.editor.commands.setContent('Something else entirely')
  })
  await act(async () => fireEvent.submit(url))

  expect(box.editor.getHTML()).not.toContain('https://example.com/docs')
  expect(onChange).not.toHaveBeenCalledWith(expect.stringContaining('https://example.com/docs'))
})
