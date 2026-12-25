// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useLinearIssuePublication } from '@/lib/work-items/linear/useLinearIssuePublication'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { linearUpdateIssue } from '@/runtime/linear/runtime-linear-issue-client'
import { referenceLinearIssue } from '@/components/sidebar/workspace-card/review/workspace-reference-fixtures.test-support'
import { LinearIssueTextEditor } from './LinearIssueTextEditor'

vi.mock('@/runtime/linear/runtime-linear-issue-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  linearUpdateIssue: vi.fn(async () => ({ ok: true }))
}))

beforeEach(() =>
  vi.stubGlobal('api', {
    ui: { setMarkdownEditorFocused: vi.fn(), onRichMarkdownContextCommand: () => vi.fn() }
  })
)
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.mocked(linearUpdateIssue).mockClear()
})

const view = (description: string, id = 'id') => (
  <TooltipProvider>
    <LinearIssueTextEditor issue={referenceLinearIssue({ id, description })} fields="description" />
  </TooltipProvider>
)
const descriptionBox = () =>
  screen.getByLabelText<HTMLElement & { editor: Editor }>('Issue description')
const clickInAndOut = () =>
  act(async () => {
    fireEvent.focus(descriptionBox())
    fireEvent.blur(descriptionBox())
  })

it('follows Linear and saves nothing when the description was not edited', async () => {
  const { rerender } = render(view('* one'))
  await clickInAndOut()
  rerender(view('* one\n* two from a teammate'))
  await clickInAndOut()

  expect(descriptionBox().textContent).toBe('onetwo from a teammate')
  expect(linearUpdateIssue).not.toHaveBeenCalled()
})

it('saves the original text when a saved edit is undone', async () => {
  const { rerender } = render(view('* one'))
  act(() => {
    descriptionBox().editor.commands.insertContentAt(3, 'typed ')
  })
  await clickInAndOut()
  rerender(view('- typed one'))
  act(() => {
    descriptionBox().editor.commands.undo()
  })
  await clickInAndOut()

  expect(vi.mocked(linearUpdateIssue).mock.calls.map(([, , updates]) => updates)).toEqual([
    { description: '- typed one' },
    { description: '* one' }
  ])
})

it("saves typed text on a new issue even when it matches the previous issue's text", async () => {
  const { rerender } = render(view('* one', 'issue-a'))
  act(() => {
    descriptionBox().editor.commands.clearContent(true)
  })
  rerender(view('', 'issue-b'))
  act(() => {
    descriptionBox().editor.commands.setContent('- one', { contentType: 'markdown' })
  })
  await clickInAndOut()

  expect(vi.mocked(linearUpdateIssue).mock.calls.map(([, id, updates]) => [id, updates])).toEqual([
    ['issue-b', { description: '- one' }]
  ])
})

const refusedIssue = referenceLinearIssue({ id: 'refused', description: '* one' })
function OpenedIssue({ opened = refusedIssue }) {
  const { issue } = useLinearIssuePublication(opened, defaultScopeSource(null))
  return (
    <TooltipProvider>
      {issue ? <LinearIssueTextEditor issue={issue} fields="description" /> : null}
    </TooltipProvider>
  )
}

it.each(['stays open', 'is closed before the answer'])(
  'keeps refused text for a retry when the issue %s',
  async (page) => {
    let refuse: () => void = () => {}
    vi.mocked(linearUpdateIssue).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          refuse = () => resolve({ ok: false, error: 'No permission' })
        })
    )
    const first = render(<OpenedIssue />)
    act(() => {
      descriptionBox().editor.commands.insertContentAt(3, 'typed ')
    })
    await clickInAndOut()
    if (page !== 'stays open') {
      first.unmount()
    }
    await act(async () => refuse())
    if (page !== 'stays open') {
      render(<OpenedIssue />)
    }
    expect(descriptionBox().textContent).toBe('typed one')

    await clickInAndOut()
    expect(vi.mocked(linearUpdateIssue).mock.calls.map(([, id, updates]) => [id, updates])).toEqual(
      [
        ['refused', { description: '- typed one' }],
        ['refused', { description: '- typed one' }]
      ]
    )
  }
)

it.each(['before the newer save', 'after the newer save'])(
  'never offers refused text over a newer saved text when the refusal arrives %s',
  async (refusal) => {
    const showError = vi.spyOn(toast, 'error')
    const opened = referenceLinearIssue({ id: `refused ${refusal}`, description: '* one' })
    let refuse: () => void = () => {}
    vi.mocked(linearUpdateIssue).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          refuse = () => resolve({ ok: false, error: 'No permission' })
        })
    )
    const first = render(<OpenedIssue opened={opened} />)
    act(() => {
      descriptionBox().editor.commands.insertContentAt(3, 'typed ')
    })
    await clickInAndOut()
    first.unmount()

    const second = render(<OpenedIssue opened={opened} />)
    if (refusal === 'before the newer save') {
      await act(async () => refuse())
    }
    act(() => {
      descriptionBox().editor.commands.setContent('- better one', { contentType: 'markdown' })
    })
    await clickInAndOut()
    second.unmount()
    if (refusal === 'after the newer save') {
      await act(async () => refuse())
    }
    expect(showError).toHaveBeenCalledWith('No permission')

    render(<OpenedIssue opened={{ ...opened, description: '- better one' }} />)
    expect(descriptionBox().textContent).toBe('better one')
    await clickInAndOut()
    expect(vi.mocked(linearUpdateIssue).mock.calls.map(([, , updates]) => updates)).toEqual([
      { description: '- typed one' },
      { description: '- better one' }
    ])
  }
)

it.each(['stays open', 'was closed and is opened again'])(
  "shows a teammate's newer text over refused text when the issue %s",
  async (page) => {
    const id = `teammate ${page}`
    let refuse: () => void = () => {}
    vi.mocked(linearUpdateIssue).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          refuse = () => resolve({ ok: false, error: 'No permission' })
        })
    )
    let editor = render(view('* one', id))
    act(() => {
      descriptionBox().editor.commands.insertContentAt(3, 'typed ')
    })
    await clickInAndOut()
    if (page !== 'stays open') {
      editor.unmount()
    }
    await act(async () => refuse())
    if (page !== 'stays open') {
      editor = render(view('* one', id))
    }
    expect(descriptionBox().textContent).toBe('typed one')

    editor.rerender(view('teammate rewrite', id))
    expect(descriptionBox().textContent).toBe('teammate rewrite')
    await clickInAndOut()
    expect(vi.mocked(linearUpdateIssue).mock.calls.map(([, , updates]) => updates)).toEqual([
      { description: '- typed one' }
    ])
  }
)
