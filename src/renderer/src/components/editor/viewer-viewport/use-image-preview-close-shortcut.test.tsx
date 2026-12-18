// @vitest-environment happy-dom
import { useRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { NativeChatMediaViewer } from '@/components/native-chat/media/notes/NativeChatMediaViewer'
import { ActivityPortalContainer } from '@/components/ui/activity-portal-container'
import { PanZoomImageDialog } from '../document-images/PanZoomImageDialog'

const SRC =
  'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/%3E'

// Stands in for the workspace router, which closes the active tab on the same chord.
const workspaceListener = vi.fn()
afterEach(() => {
  cleanup()
  removeAppKeyListener('keydown', workspaceListener)
  workspaceListener.mockClear()
})

function Viewer({
  onOpenChange,
  dialogAbove = false
}: {
  onOpenChange: (open: boolean) => void
  dialogAbove?: boolean
}): React.JSX.Element {
  const opener = useRef<HTMLDivElement>(null)
  return (
    <div ref={opener}>
      <NativeChatMediaViewer
        open
        onOpenChange={onOpenChange}
        src={SRC}
        title="a.png"
        source={{ path: '/a.png' }}
        opener={opener}
        annotatable={false}
      />
      {dialogAbove ? (
        <Dialog open>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>Above</DialogTitle>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  )
}

async function pressTabClose(): Promise<KeyboardEvent> {
  await vi.waitFor(() =>
    expect(document.querySelectorAll('[role="dialog"][data-state="open"]').length).toBeGreaterThan(
      0
    )
  )
  addAppKeyListener('keydown', workspaceListener)
  const mod = getShortcutPlatform() === 'darwin' ? { metaKey: true } : { ctrlKey: true }
  const event = new KeyboardEvent('keydown', {
    key: 'w',
    code: 'KeyW',
    ...mod,
    bubbles: true,
    cancelable: true
  })
  act(() => {
    ;(document.activeElement ?? document.body).dispatchEvent(event)
  })
  return event
}

it('Escape closes the image preview and stops before page listeners behind it', async () => {
  const onOpenChange = vi.fn()
  const pageListener = vi.fn()
  render(<PanZoomImageDialog open onOpenChange={onOpenChange} src={SRC} title="a.png" />)
  addAppKeyListener('keydown', pageListener)
  await vi.waitFor(() =>
    expect(document.querySelectorAll('[role="dialog"][data-state="open"]').length).toBeGreaterThan(
      0
    )
  )
  const event = new KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true
  })
  act(() => {
    ;(document.activeElement ?? document.body).dispatchEvent(event)
  })
  removeAppKeyListener('keydown', pageListener)
  expect(onOpenChange).toHaveBeenCalledWith(false)
  expect(event.defaultPrevented).toBe(true)
  expect(pageListener).not.toHaveBeenCalled()
})

it('the tab close chord closes the image viewer, not the workspace tab behind it', async () => {
  const onOpenChange = vi.fn()
  render(<Viewer onOpenChange={onOpenChange} />)

  const event = await pressTabClose()

  expect(onOpenChange).toHaveBeenCalledWith(false)
  expect(event.defaultPrevented).toBe(true)
  expect(workspaceListener).not.toHaveBeenCalled()
})

it('closes the shown viewer when a hidden pane mounted later still has one open', async () => {
  const shown = vi.fn()
  const hidden = vi.fn()
  render(
    <>
      <ActivityPortalContainer visible>
        <Viewer onOpenChange={shown} />
      </ActivityPortalContainer>
      <ActivityPortalContainer visible={false}>
        <Viewer onOpenChange={hidden} />
      </ActivityPortalContainer>
    </>
  )
  await vi.waitFor(() =>
    expect(document.querySelectorAll('[role="dialog"][data-state="open"]')).toHaveLength(2)
  )

  const event = await pressTabClose()

  expect(shown).toHaveBeenCalledWith(false)
  expect(hidden).not.toHaveBeenCalled()
  expect(event.defaultPrevented).toBe(true)
  expect(workspaceListener).not.toHaveBeenCalled()
})

it('leaves the chord to the workspace modal gate while a dialog is above the viewer', async () => {
  const onOpenChange = vi.fn()
  render(<Viewer onOpenChange={onOpenChange} dialogAbove />)

  const event = await pressTabClose()

  expect(onOpenChange).not.toHaveBeenCalled()
  expect(event.defaultPrevented).toBe(false)
  expect(workspaceListener).toHaveBeenCalledOnce()
})

it('a busy document image preview keeps the chord from the workspace without closing', async () => {
  const onOpenChange = vi.fn()
  const view = render(
    <PanZoomImageDialog open onOpenChange={onOpenChange} src={SRC} title="a.png" busy />
  )

  const busyEvent = await pressTabClose()

  expect(onOpenChange).not.toHaveBeenCalled()
  expect(busyEvent.defaultPrevented).toBe(true)
  expect(workspaceListener).not.toHaveBeenCalled()

  view.rerender(<PanZoomImageDialog open onOpenChange={onOpenChange} src={SRC} title="a.png" />)
  await pressTabClose()

  expect(onOpenChange).toHaveBeenCalledWith(false)
  expect(workspaceListener).not.toHaveBeenCalled()
})
