// @vitest-environment happy-dom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useNewBotFocusReturn } from '@/components/bots/NewBotDialogShell'
import {
  nominateNativeChatMediaViewerReplacement,
  useNativeChatMediaViewerFocus,
  useNativeChatMediaViewerFocusSession
} from '@/components/native-chat/media/notes/use-native-chat-media-viewer-focus'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import {
  RuntimeServersPageProvider,
  useRuntimeServersPage
} from '@/components/settings/runtime-environments/runtime-servers-page-context'
import { markOverlayExitInterrupted, restoreFocusOnClose } from './overlay-focus-ownership'

afterEach(() => {
  document.documentElement.classList.remove('window-hidden')
  cleanup()
  vi.useRealTimers()
})

function DialogWithTrigger({
  open,
  onCloseAutoFocus
}: {
  open: boolean
  onCloseAutoFocus?: (event: Event) => void
}) {
  return (
    <Dialog open={open}>
      <DialogTrigger>Open</DialogTrigger>
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogTitle>Confirm</DialogTitle>
        <input />
      </DialogContent>
      <input />
    </Dialog>
  )
}

it.each([
  { close: 'during exit animation', claimed: true, expected: 'input' },
  { close: 'during exit animation', claimed: false, expected: 'trigger' },
  { close: 'while hidden', claimed: true, expected: 'input' },
  { close: 'while hidden', claimed: false, expected: 'trigger' },
  { close: 'while visible', claimed: true, expected: 'trigger' }
])(
  'returns focus to the $expected after closing $close (claimed=$claimed)',
  ({ close, claimed, expected }) => {
    vi.useFakeTimers()
    const { getByRole, rerender } = render(<DialogWithTrigger open={false} />)
    const trigger = getByRole('button')
    const input = getByRole('textbox')
    trigger.focus()
    rerender(<DialogWithTrigger open />)
    if (close === 'during exit animation') {
      markOverlayExitInterrupted(getByRole('dialog'))
    } else if (close === 'while hidden') {
      document.documentElement.classList.add('window-hidden')
    }
    rerender(<DialogWithTrigger open={false} />)
    document.documentElement.classList.remove('window-hidden')
    if (claimed) {
      input.focus()
    }
    act(() => {
      vi.runOnlyPendingTimers()
    })
    expect(document.activeElement).toBe(expected === 'trigger' ? trigger : input)
  }
)

it('discards the Add server opener even when an interrupted close cannot restore it', () => {
  vi.useFakeTimers()
  const { result } = renderHook(useRuntimeServersPage, { wrapper: RuntimeServersPageProvider })
  const { restoreAddFocus, addButtonRef, setDialog } = result.current
  const view = (open: boolean) => (
    <>
      <button ref={addButtonRef}>Fallback</button>
      <DialogWithTrigger open={open} onCloseAutoFocus={restoreAddFocus} />
    </>
  )
  const { getByRole, rerender } = render(view(false))
  const opener = getByRole('button', { name: 'Open' })
  const input = getByRole('textbox')
  opener.focus()
  act(() => setDialog('add', opener))
  rerender(view(true))
  markOverlayExitInterrupted(getByRole('dialog'))
  act(() => setDialog(null))
  rerender(view(false))
  input.focus()
  act(() => {
    vi.runOnlyPendingTimers()
  })
  expect(document.activeElement).toBe(input)

  restoreAddFocus(new Event('close', { cancelable: true }))
  expect(document.activeElement).toBe(addButtonRef.current)
})

it('skips custom focus returns only when the incoming close was canceled', () => {
  const { getByRole } = render(<DialogWithTrigger open={false} />)
  const input = getByRole('textbox')
  const trigger = getByRole('button')
  const restore = () => input.focus()
  trigger.focus()
  const canceled = new Event('close', { cancelable: true })
  canceled.preventDefault()
  restoreFocusOnClose(canceled, restore)
  expect(document.activeElement).toBe(trigger)
  const ordinary = new Event('close', { cancelable: true })
  restoreFocusOnClose(ordinary, restore)
  expect(document.activeElement).toBe(input)
  expect(ordinary.defaultPrevented).toBe(true)
})

it('consumes creation state without restoring a canceled New Bot opener', () => {
  const { getByRole } = render(<DialogWithTrigger open={false} />)
  const opener = getByRole('button')
  const newer = getByRole('textbox')
  const { result } = renderHook(() => useNewBotFocusReturn({ current: opener }))
  const canceled = new Event('close', { cancelable: true })
  canceled.preventDefault()
  newer.focus()
  result.current.onCloseAutoFocus(canceled)
  expect(document.activeElement).toBe(newer)
  result.current.markCreated()
  result.current.onCloseAutoFocus(canceled)
  result.current.onCloseAutoFocus(new Event('close', { cancelable: true }))
  expect(document.activeElement).toBe(opener)
})

it('releases the media opener and its replacement even on a canceled close', () => {
  const { getByRole } = render(<DialogWithTrigger open={false} />)
  const opener = getByRole('button')
  const newer = getByRole('textbox')
  opener.dataset.nativeChatAttachmentId = 'replacement'
  opener.focus()
  const { result, unmount } = renderHook(() =>
    useNativeChatMediaViewerFocus(useNativeChatMediaViewerFocusSession(), () => newer.focus())
  )
  result.current.onOpenAutoFocus(new Event('open', { cancelable: true }))
  nominateNativeChatMediaViewerReplacement('replacement')
  unmount()
  const canceled = new Event('close', { cancelable: true })
  canceled.preventDefault()
  result.current.onCloseAutoFocus(canceled)
  expect(document.activeElement).toBe(newer)
  result.current.onCloseAutoFocus(new Event('close', { cancelable: true }))
  expect(document.activeElement).toBe(newer)
})
