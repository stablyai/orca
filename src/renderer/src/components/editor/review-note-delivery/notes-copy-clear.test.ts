// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { SupersededClipboardWriteError } from '../../../../../shared/clipboard/clipboard-text'
import { copyNotesText } from './notes-copy-clear'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), message: vi.fn(), success: vi.fn() } }))

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

function stubClipboardWrite(write: (text: string) => Promise<void>): void {
  vi.stubGlobal('api', { ui: { writeClipboardText: write } })
}

it('shows no failure toast when a newer copy takes the clipboard first', async () => {
  stubClipboardWrite(() =>
    Promise.reject(new SupersededClipboardWriteError('Clipboard write superseded'))
  )
  await copyNotesText('notes')
  expect(toast.error).not.toHaveBeenCalled()
})

it('reports a write that actually fails', async () => {
  stubClipboardWrite(() => Promise.reject(new Error('Clipboard write denied')))
  await copyNotesText('notes')
  expect(toast.error).toHaveBeenCalledTimes(1)
})
