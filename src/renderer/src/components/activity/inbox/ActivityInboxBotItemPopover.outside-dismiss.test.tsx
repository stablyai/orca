// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { TooltipProvider } from '@/components/ui/tooltip'
import { LinkActionPopover } from '@/components/link-actions/LinkActionPopover'
import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { ActivityInboxRow } from './ActivityInboxRow'
import { ActivityInboxBotItemPopoverFrame } from './ActivityInboxBotItemPopover'

function dispatchPointerDown(target: Document | Element | Node | Window): void {
  fireEvent(
    target,
    new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerType: 'mouse'
    })
  )
}

async function flushTick(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function makeLinkRequest(): LinkActionRequest {
  return {
    kind: 'url',
    destination: 'https://github.com/stablyai/orca/pull/66528',
    anchorX: 120,
    anchorY: 120,
    primary: { label: 'Open in Orca Browser', external: false, run: vi.fn() },
    restoreFocus: vi.fn()
  }
}

function TwoRowInboxHarness({
  initialOpenKey = 'item:1',
  onOpenChangeSpy,
  onAgentRowClick,
  renderPopoverBody
}: {
  initialOpenKey?: string | null
  onOpenChangeSpy?: (key: string, open: boolean) => void
  onAgentRowClick?: () => void
  renderPopoverBody?: () => React.ReactNode
}): React.JSX.Element {
  const [openKey, setOpenKey] = useState<string | null>(initialOpenKey)
  const handleOpenChange = (key: string, nextOpen: boolean): void => {
    onOpenChangeSpy?.(key, nextOpen)
    setOpenKey((current) => (nextOpen ? key : current === key ? null : current))
  }

  return (
    <TooltipProvider>
      <div className="flex">
        <div data-testid="activity-sidebar">
          <div data-testid="activity-empty-bg">Empty inbox background</div>
          <div role="list">
            {(['item:1', 'item:2'] as const).map((key, index) => (
              <ActivityInboxBotItemPopoverFrame
                key={key}
                bot={fixtureCos}
                itemTitle={`Item ${index + 1}`}
                open={openKey === key}
                onOpenChange={(nextOpen) => handleOpenChange(key, nextOpen)}
                onOpenInBot={() => handleOpenChange(key, false)}
                renderAnchor={(controlsId, anchorRef) => (
                  <ActivityInboxRow
                    ref={anchorRef}
                    rowKey={key}
                    avatar={<span />}
                    title={fixtureCos.name}
                    line={`Item ${index + 1}`}
                    contextIcon={<span />}
                    context={`#${index + 1} · Needs you`}
                    selected={openKey === key}
                    popupExpanded={openKey === key}
                    popupControlsId={controlsId}
                    actions={
                      <button type="button" aria-label={`Mark item ${index + 1} read`}>
                        Read
                      </button>
                    }
                    onOpen={() => handleOpenChange(key, openKey !== key)}
                  />
                )}
              >
                {() =>
                  renderPopoverBody ? (
                    renderPopoverBody()
                  ) : (
                    <div data-testid={`card-body-${index + 1}`}>
                      <p data-testid="card-text">Card content for item {index + 1}</p>
                      <input aria-label="Reply input" />
                    </div>
                  )
                }
              </ActivityInboxBotItemPopoverFrame>
            ))}
            <ActivityInboxRow
              rowKey="agent:1"
              avatar={<span />}
              title="Worker agent"
              line="Finished turn"
              contextIcon={<span />}
              context="Done · main"
              selected={false}
              onOpen={() => onAgentRowClick?.()}
            />
          </div>
        </div>
        <div data-testid="main-workspace">
          <button type="button">Outside focusable button</button>
          <div data-testid="stopped-pointerdown-pane" onPointerDown={(e) => e.stopPropagation()}>
            Terminal surface
          </div>
          <div
            data-testid="stopped-click-card"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            Native chat card
          </div>
        </div>
        <div data-sonner-toaster="">
          <button type="button">Toast action</button>
        </div>
        <HoverCard open>
          <HoverCardTrigger asChild>
            <button type="button">External hover trigger</button>
          </HoverCardTrigger>
          <HoverCardContent>
            <button type="button">External hover button</button>
          </HoverCardContent>
        </HoverCard>
      </div>
    </TooltipProvider>
  )
}

function NestedPortalsBody(): React.JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false)
  const [overflowOpen, setOverflowOpen] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [linkReq, setLinkReq] = useState<LinkActionRequest | null>(null)
  return (
    <div>
      <p data-testid="in-card-paragraph">Inside text</p>
      <input aria-label="In-card comment" />
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button size="xs">Status menu</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onSelect={() => setMenuOpen(false)}>Mark done</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Popover open={overflowOpen} onOpenChange={setOverflowOpen}>
        <PopoverTrigger asChild>
          <Button size="xs">+3</Button>
        </PopoverTrigger>
        <PopoverContent>
          <button type="button">Overflow link row</button>
        </PopoverContent>
      </Popover>
      <Button size="xs" onClick={() => setLinkReq(makeLinkRequest())}>
        Open link actions
      </Button>
      <LinkActionPopover request={linkReq} onClose={() => setLinkReq(null)} />
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogTrigger asChild>
          <Button size="xs">Preview attachment</Button>
        </DialogTrigger>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Attachment preview</DialogTitle>
          <button type="button">Inside preview dialog</button>
        </DialogContent>
      </Dialog>
      <HoverCard open>
        <HoverCardTrigger asChild>
          <button type="button">PR chip</button>
        </HoverCardTrigger>
        <HoverCardContent>
          <button type="button">Retry PR preview</button>
        </HoverCardContent>
      </HoverCard>
    </div>
  )
}

afterEach(cleanup)

describe('ActivityInboxBotItemPopover outside dismissal', () => {
  it('closes on outside pointerdown even when propagation stops or no click fires, without stealing focus', async () => {
    const onOpenChange = vi.fn()
    const mountFresh = (): void => {
      cleanup()
      onOpenChange.mockClear()
      render(<TwoRowInboxHarness onOpenChangeSpy={onOpenChange} />)
    }

    mountFresh()
    dispatchPointerDown(screen.getByTestId('activity-empty-bg'))
    expect(onOpenChange).toHaveBeenCalledWith('item:1', false)
    expect(screen.queryByRole('dialog', { name: 'Item 1' })).toBeNull()

    mountFresh()
    const stoppedPointerDown = screen.getByTestId('stopped-pointerdown-pane')
    stoppedPointerDown.addEventListener('pointerdown', (e) => e.stopPropagation())
    dispatchPointerDown(stoppedPointerDown)
    expect(onOpenChange).toHaveBeenCalledWith('item:1', false)
    expect(screen.queryByRole('dialog', { name: 'Item 1' })).toBeNull()

    mountFresh()
    const stoppedClick = screen.getByTestId('stopped-click-card')
    stoppedClick.addEventListener('mousedown', (e) => e.stopPropagation())
    stoppedClick.addEventListener('click', (e) => e.stopPropagation())
    dispatchPointerDown(stoppedClick)
    fireEvent.mouseDown(stoppedClick)
    fireEvent.mouseUp(stoppedClick)
    fireEvent.click(stoppedClick)
    expect(onOpenChange).toHaveBeenCalledWith('item:1', false)
    expect(screen.queryByRole('dialog', { name: 'Item 1' })).toBeNull()

    mountFresh()
    const outsideButton = screen.getByRole('button', { name: 'Outside focusable button' })
    dispatchPointerDown(outsideButton)
    outsideButton.focus()
    await flushTick()
    expect(screen.queryByRole('dialog', { name: 'Item 1' })).toBeNull()
    expect(document.activeElement).toBe(outsideButton)
  })

  it('closes when focus moves into an embedded webview or iframe, but stays open on plain OS window blur', () => {
    const onOpenChange = vi.fn()
    render(<TwoRowInboxHarness onOpenChangeSpy={onOpenChange} />)

    fireEvent.blur(window)
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Item 1' })).toBeTruthy()

    const webview = document.createElement('webview')
    webview.tabIndex = -1
    document.body.append(webview)
    try {
      fireEvent.focusIn(webview)
      expect(onOpenChange).toHaveBeenCalledWith('item:1', false)
      expect(screen.queryByRole('dialog', { name: 'Item 1' })).toBeNull()
    } finally {
      webview.remove()
    }

    cleanup()
    onOpenChange.mockClear()
    render(<TwoRowInboxHarness onOpenChangeSpy={onOpenChange} />)
    const iframe = document.createElement('iframe')
    iframe.tabIndex = -1
    document.body.append(iframe)
    try {
      iframe.focus()
      expect(document.activeElement).toBe(iframe)
      fireEvent.blur(window)
      expect(onOpenChange).toHaveBeenCalledWith('item:1', false)
      expect(screen.queryByRole('dialog', { name: 'Item 1' })).toBeNull()
    } finally {
      iframe.remove()
    }
  })

  it('stays open on in-card interactions, toasts, and nested portals, while external hover cards close it', async () => {
    const onOpenChange = vi.fn()
    render(
      <TwoRowInboxHarness
        onOpenChangeSpy={onOpenChange}
        renderPopoverBody={() => <NestedPortalsBody />}
      />
    )

    dispatchPointerDown(screen.getByTestId('in-card-paragraph').firstChild!)
    dispatchPointerDown(screen.getByLabelText('In-card comment'))
    dispatchPointerDown(screen.getByRole('button', { name: 'Toast action' }))
    dispatchPointerDown(screen.getByRole('button', { name: 'Retry PR preview' }))
    expect(onOpenChange).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '+3' }))
    dispatchPointerDown(screen.getByRole('button', { name: 'Overflow link row' }))
    dispatchPointerDown(screen.getByLabelText('In-card comment'))
    expect(onOpenChange).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Open link actions' }))
    dispatchPointerDown(screen.getByRole('button', { name: 'Copy link' }))
    dispatchPointerDown(screen.getByLabelText('In-card comment'))
    expect(onOpenChange).not.toHaveBeenCalled()

    // Modal Status menu: inside click keeps both open; outside click closes only the menu.
    dispatchPointerDown(screen.getByRole('button', { name: 'Status menu' }))
    await flushTick()
    dispatchPointerDown(screen.getByRole('menuitem', { name: 'Mark done' }))
    expect(onOpenChange).not.toHaveBeenCalled()
    dispatchPointerDown(screen.getByTestId('main-workspace'))
    expect(screen.queryByRole('menuitem', { name: 'Mark done' })).toBeNull()
    expect(onOpenChange).not.toHaveBeenCalled()

    // Modal Attachment Dialog: inside click or scrim click keeps the card open underneath.
    fireEvent.click(screen.getByRole('button', { name: 'Preview attachment' }))
    await flushTick()
    dispatchPointerDown(screen.getByRole('button', { name: 'Inside preview dialog' }))
    const overlay = document.querySelector('[data-slot="dialog-overlay"]')
    expect(overlay).not.toBeNull()
    dispatchPointerDown(overlay!)
    const previewDialog = screen.queryByRole('dialog', { name: 'Attachment preview' })
    if (previewDialog) {
      fireEvent.keyDown(previewDialog, { key: 'Escape', bubbles: true })
    }
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Item 1' })).toBeTruthy()

    // External hover card (not opened from this popover) closes the card.
    dispatchPointerDown(screen.getByRole('button', { name: 'External hover button' }))
    expect(onOpenChange).toHaveBeenCalledWith('item:1', false)
    expect(screen.queryByRole('dialog', { name: 'Item 1' })).toBeNull()
  })

  it('handles Activity row switching, same-row toggle, row controls, agent rows, and Escape cleanly', async () => {
    const onOpenChange = vi.fn()
    const onAgentRowClick = vi.fn()
    render(<TwoRowInboxHarness onOpenChangeSpy={onOpenChange} onAgentRowClick={onAgentRowClick} />)

    dispatchPointerDown(screen.getByRole('button', { name: 'Mark item 1 read' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark item 1 read' }))
    expect(onOpenChange).not.toHaveBeenCalled()

    const row2Button = screen.getByRole('button', { name: /Item 2/ })
    dispatchPointerDown(row2Button)
    fireEvent.click(row2Button)
    expect(screen.queryByRole('dialog', { name: 'Item 1' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Item 2' })).toBeTruthy()

    onOpenChange.mockClear()
    dispatchPointerDown(row2Button)
    fireEvent.click(row2Button)
    expect(onOpenChange).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledWith('item:2', false)
    expect(screen.queryByRole('dialog', { name: 'Item 2' })).toBeNull()

    const row1Button = screen.getByRole('button', { name: /Item 1/ })
    fireEvent.click(row1Button)
    const agentRowButton = screen.getByRole('button', { name: /Worker agent/ })
    dispatchPointerDown(agentRowButton)
    fireEvent.click(agentRowButton)
    expect(screen.queryByRole('dialog', { name: 'Item 1' })).toBeNull()
    expect(onAgentRowClick).toHaveBeenCalledTimes(1)

    fireEvent.click(row1Button)
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Item 1' }), {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    })
    await flushTick()
    expect(screen.queryByRole('dialog', { name: 'Item 1' })).toBeNull()
    expect(document.activeElement).toBe(row1Button)
  })

  it('removes global window/document listeners when closed or unmounted', () => {
    const addWindow = vi.spyOn(window, 'addEventListener')
    const removeWindow = vi.spyOn(window, 'removeEventListener')
    const addDoc = vi.spyOn(document, 'addEventListener')
    const removeDoc = vi.spyOn(document, 'removeEventListener')
    try {
      const { unmount } = render(<TwoRowInboxHarness initialOpenKey="item:1" />)
      const pointerDownAdds = addWindow.mock.calls.filter(
        ([type, , options]) => type === 'pointerdown' && options === true
      )
      const blurAdds = addWindow.mock.calls.filter(([type]) => type === 'blur')
      const focusInAdds = addDoc.mock.calls.filter(
        ([type, , options]) => type === 'focusin' && options === true
      )
      expect(pointerDownAdds.length).toBeGreaterThanOrEqual(1)
      expect(blurAdds.length).toBeGreaterThanOrEqual(1)
      expect(focusInAdds.length).toBeGreaterThanOrEqual(1)
      unmount()
      for (const [, handler] of pointerDownAdds) {
        expect(removeWindow).toHaveBeenCalledWith('pointerdown', handler, true)
      }
      for (const [, handler] of blurAdds) {
        expect(removeWindow).toHaveBeenCalledWith('blur', handler)
      }
      for (const [, handler] of focusInAdds) {
        expect(removeDoc).toHaveBeenCalledWith('focusin', handler, true)
      }
    } finally {
      addWindow.mockRestore()
      removeWindow.mockRestore()
      addDoc.mockRestore()
      removeDoc.mockRestore()
    }
  })
})
