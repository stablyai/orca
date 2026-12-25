// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as EagerDataset from '@/lib/workspace/display/workspace-emoji-shortcode-dataset-eager'

let arrive = (): void => {}

// Holds the real dataset chunk back, as a slow link does on the first emoji-aware field after launch.
beforeEach(() => {
  vi.resetModules()
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve
  })
  vi.doMock(
    '@/lib/workspace/display/workspace-emoji-shortcode-dataset-eager',
    async (importOriginal) => {
      await arrived
      return importOriginal<typeof EagerDataset>()
    }
  )
})
afterEach(cleanup)

function type(
  input: HTMLInputElement,
  value: string,
  selectionStart = value.length,
  selectionEnd = selectionStart
): void {
  fireEvent.change(input, { target: { value, selectionStart, selectionEnd } })
}

async function startRename(displayName: string): Promise<{
  input: HTMLInputElement
  onRename: ReturnType<typeof vi.fn<(name: string) => void>>
  unmount: () => void
}> {
  const { WorktreeTitleInlineRename } =
    await import('@/components/sidebar/workspace-card/identity/WorktreeTitleInlineRename')
  const { TooltipProvider } = await import('@/components/ui/tooltip')
  const onRename = vi.fn<(name: string) => void>()
  const { unmount } = render(
    <TooltipProvider>
      <WorktreeTitleInlineRename displayName={displayName} onRename={onRename} />
    </TooltipProvider>
  )
  fireEvent.doubleClick(screen.getByText(displayName))
  return { input: await screen.findByRole<HTMLInputElement>('textbox'), onRename, unmount }
}

async function arriveAndSettle(): Promise<void> {
  await act(async () => {
    arrive()
    const { loadWorkspaceEmojiShortcodeDataset } =
      await import('@/lib/workspace/display/workspace-emoji-shortcode-dataset')
    await loadWorkspaceEmojiShortcodeDataset()
  })
}

it('renames to the emoji when Enter lands before the dataset', async () => {
  const { input, onRename } = await startRename('Old name')
  type(input, 'fix :wink:')
  type(input, 'fix :wink: now')
  fireEvent.keyDown(input, { key: 'Enter' })
  await arriveAndSettle()
  await vi.waitFor(() => expect(onRename.mock.calls).toEqual([['fix 😉 now']]))
})

it('leaves a shortcode that was already literal text in the name alone', async () => {
  const { input, onRename } = await startRename(':wink: old')
  type(input, ':wink: old :wink:')
  type(input, ':wink: old :wink: :rocket:')
  fireEvent.keyDown(input, { key: 'Enter' })
  await arriveAndSettle()
  await vi.waitFor(() => expect(onRename.mock.calls).toEqual([[':wink: old 😉 🚀']]))
})

it('leaves a literal shortcode alone after a rename that typed the same one is cancelled', async () => {
  const cancelled = await startRename('Other name')
  type(cancelled.input, ':wink:')
  fireEvent.keyDown(cancelled.input, { key: 'Escape' })
  cancelled.unmount()

  const { input, onRename } = await startRename(':wink: old')
  type(input, ':wink: older')
  fireEvent.keyDown(input, { key: 'Enter' })
  await arriveAndSettle()
  await vi.waitFor(() => expect(onRename.mock.calls).toEqual([[':wink: older']]))
})

it('leaves a source name alone when it replaces a name that ends in the same shortcode', async () => {
  const { PendingWorkspaceEmojiShortcodes } =
    await import('@/lib/workspace/display/pending-workspace-emoji-shortcodes')
  const pending = new PendingWorkspaceEmojiShortcodes()
  pending.edit(' fix :wink: ', 11)
  const prefilled = pending.carryTo('fix :wink:')
  pending.follow('Handle :wink:')
  await arriveAndSettle()
  expect(pending.complete('Handle :wink:')).toBeNull()
  expect(prefilled.complete('fix :wink:')?.value).toBe('fix 😉')
})

it('leaves a literal shortcode alone after the same one is typed beside it and deleted', async () => {
  const { input, onRename } = await startRename('old :wink:')
  type(input, ':wink: old :wink:', 6)
  type(input, 'old :wink:', 0)
  type(input, 'older :wink:', 5)
  fireEvent.keyDown(input, { key: 'Enter' })
  await arriveAndSettle()
  await vi.waitFor(() => expect(onRename.mock.calls).toEqual([['older :wink:']]))
})

it('completes the typed shortcode when the same literal one is later pasted before it', async () => {
  const { input, onRename } = await startRename('Old name')
  type(input, ':wink:')
  type(input, 'keep :wink: text :wink:', 17)
  fireEvent.keyDown(input, { key: 'Enter' })
  await arriveAndSettle()
  await vi.waitFor(() => expect(onRename.mock.calls).toEqual([['keep :wink: text 😉']]))
})

it('leaves a typed shortcode as text while the space before it is deleted', async () => {
  const { input, onRename } = await startRename('Old name')
  type(input, 'x :wink:')
  type(input, 'x:wink:', 1)
  type(input, 'x:wink: y')
  type(input, 'x:wink: y :wave:')
  type(input, 'x:wink: y:wave:', 9)
  type(input, 'x:wink: y :wave:', 10)
  fireEvent.keyDown(input, { key: 'Enter' })
  await arriveAndSettle()
  await vi.waitFor(() => expect(onRename.mock.calls).toEqual([['x:wink: y 👋']]))
})

it('leaves a literal shortcode alone when undo brings it back over a typed one', async () => {
  const { input } = await startRename(':wink: tail')
  type(input, 'x :wink: tail', 8)
  type(input, ':wink: tail', 0, 6)
  await arriveAndSettle()
  expect(input.value).toBe(':wink: tail')
})

it('keeps the emoji when the renaming row unmounts before the dataset lands', async () => {
  const { input, onRename, unmount } = await startRename('Old name')
  type(input, ':wink:')
  unmount()
  await arriveAndSettle()
  await vi.waitFor(() => expect(onRename.mock.calls).toEqual([['😉']]))
})

it('creates a workspace named with the emoji when Create lands before the dataset', async () => {
  const { useCreateAfterEmojiShortcodes } =
    await import('@/components/new-workspace/composer/use-create-after-emoji-shortcodes')
  const created: string[] = []
  function Composer(): React.JSX.Element {
    const [name, setName] = useState('')
    const { handleCreate, pendingEmojiShortcodes } = useCreateAfterEmojiShortcodes(
      { name, onNameValueChange: setName },
      false,
      async () => {
        created.push(name)
      }
    )
    return (
      <>
        <input
          value={name}
          onChange={({ target }) => {
            pendingEmojiShortcodes.edit(target.value, target.value.length)
            setName(target.value)
          }}
        />
        <button type="button" onClick={handleCreate} />
      </>
    )
  }
  render(<Composer />)
  type(screen.getByRole<HTMLInputElement>('textbox'), 'ship :rocket:')
  fireEvent.click(screen.getByRole('button'))
  expect(created).toEqual([])
  await arriveAndSettle()
  await vi.waitFor(() => expect(created).toEqual(['ship 🚀']))
})

it('keeps the caret where the user is typing when the dataset lands', async () => {
  const { input } = await startRename('Old name')
  type(input, ':wink:')
  type(input, ':wink: n old')
  input.setSelectionRange(8, 8)
  await arriveAndSettle()
  expect([input.value, input.selectionStart]).toEqual(['😉 n old', 4])

  // The next key lands before the browser paints; no later frame may move the caret back.
  fireEvent.change(input, { target: { value: '😉 ne old', selectionStart: 5 } })
  await new Promise((resolve) => requestAnimationFrame(resolve))
  expect([input.value, input.selectionStart]).toEqual(['😉 ne old', 5])
})
