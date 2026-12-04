// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Toaster, toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import { showBackgroundLinkOpenToast } from '@/lib/browser/navigation/background-link-open-toast'
import { useBotItemLinkContext } from '@/components/bots/items/bot-item-links-background'
import type { NativeChatFileLinkContext } from '@/components/native-chat/links/actions/native-chat-file-link-context'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { ActivityInboxBotItemPopoverFrame } from './ActivityInboxBotItemPopover'

const reveal = vi.hoisted(() => vi.fn())
vi.mock('@/lib/browser/navigation/background-link-page-reveal', () => ({
  revealBackgroundLinkPage: reveal
}))

afterEach(async () => {
  // Sonner unmounts a closing toast on a timer, and dismissing it again restarts one; let a
  // closing toast go first, then dismiss the rest, so no timer outlives the environment.
  await waitFor(() =>
    expect(document.querySelector('[data-sonner-toast][data-removed="true"]')).toBeNull()
  )
  act(() => {
    toast.dismiss()
  })
  await waitFor(() => expect(document.querySelector('[data-sonner-toast]')).toBeNull())
  cleanup()
  vi.unstubAllGlobals()
})

const BOT_CONTEXT: NativeChatFileLinkContext = {
  worktreeId: 'folder:bot',
  worktreePath: '/bots/chief',
  runtimeEnvironmentId: null
}

function LinkPlacement(): React.JSX.Element {
  const context = useBotItemLinkContext(BOT_CONTEXT)
  return (
    <span data-testid="placement">
      {context?.openWebLinksInBackground ? 'background' : 'front'}
    </span>
  )
}

const noop = (): void => {}

it('the Activity item popover marks its item links to open in the background', () => {
  render(
    <ActivityInboxBotItemPopoverFrame
      bot={fixtureCos}
      itemTitle="Item"
      open
      onOpenChange={noop}
      onOpenInBot={noop}
      renderAnchor={(_controlsId, anchorRef) => <div ref={anchorRef} />}
    >
      {() => <LinkPlacement />}
    </ActivityInboxBotItemPopoverFrame>
  )

  expect(screen.getByTestId('placement').textContent).toBe('background')
})

it("the bot's own item page keeps opening links in front", () => {
  render(<LinkPlacement />)

  expect(screen.getByTestId('placement').textContent).toBe('front')
})

it("the background-open toast's Show is not swallowed by the popover's outside-click dismiss", async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    }
  )
  const onOpenChange = vi.fn()
  render(
    <>
      <ActivityInboxBotItemPopoverFrame
        bot={fixtureCos}
        itemTitle="Item"
        open
        onOpenChange={onOpenChange}
        onOpenInBot={noop}
        renderAnchor={(_controlsId, anchorRef) => <div ref={anchorRef} />}
      >
        {() => <LinkPlacement />}
      </ActivityInboxBotItemPopoverFrame>
      <Toaster />
    </>
  )
  act(() => showBackgroundLinkOpenToast({ worktreeId: 'folder:bot', pageId: 'page-1' }))
  // The popover starts listening for outside presses a tick after it opens.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

  const show = screen.getByRole('button', { name: 'Show' })
  fireEvent.pointerDown(show)
  fireEvent.click(show)

  expect(onOpenChange).not.toHaveBeenCalled()
  await waitFor(() =>
    expect(reveal).toHaveBeenCalledWith({ worktreeId: 'folder:bot', pageId: 'page-1' })
  )
})

it('lifts toasts above the popover only while it is open', () => {
  const frame = (open: boolean): React.JSX.Element => (
    <ActivityInboxBotItemPopoverFrame
      bot={fixtureCos}
      itemTitle="Item"
      open={open}
      onOpenChange={noop}
      onOpenInBot={noop}
      renderAnchor={(_controlsId, anchorRef) => <div ref={anchorRef} />}
    >
      {() => <LinkPlacement />}
    </ActivityInboxBotItemPopoverFrame>
  )
  // main.css raises the toaster above the popover's layer under this body attribute.
  const { rerender } = render(frame(true))
  expect(document.body.hasAttribute('data-activity-item-popover-open')).toBe(true)

  rerender(frame(false))
  expect(document.body.hasAttribute('data-activity-item-popover-open')).toBe(false)
})
