// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from './dialog'
import { DialogCancel } from './dialog-parts'
import { Popover, PopoverContent } from './popover'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from './sheet'

afterEach(cleanup)

const TITLE_CLOSE_SPACE_CLASS = '[&>[data-slot=dialog-title]]:pr-8'

describe('DialogHeader close-button spacing', () => {
  it('reserves right padding for direct DialogTitle children when the close button is shown', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Claude Code and Codex history from deleted workspaces?</DialogTitle>
            <DialogDescription>Deleted chats cannot be recovered.</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>
    )

    const title = screen.getByRole('heading', {
      name: 'Delete Claude Code and Codex history from deleted workspaces?'
    })
    const header = title.closest('[data-slot="dialog-header"]')
    const description = screen.getByText('Deleted chats cannot be recovered.')

    expect(header?.className).toContain(TITLE_CLOSE_SPACE_CLASS)
    expect(description.className).not.toContain('pr-8')
  })

  it('keeps full title width when showCloseButton is false', () => {
    render(
      <Dialog open>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>No close button</DialogTitle>
            <DialogDescription>Description</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>
    )

    const header = screen
      .getByRole('heading', { name: 'No close button' })
      .closest('[data-slot="dialog-header"]')
    expect(header?.className).not.toContain(TITLE_CLOSE_SPACE_CLASS)
  })

  it('keeps full title width on unified dialogs by default and reserves space when showCloseButton is true', () => {
    const { rerender } = render(
      <Dialog open>
        <DialogContent size="confirm">
          <DialogHeader>
            <DialogTitle>Unified confirm</DialogTitle>
            <DialogDescription>Description</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>
    )

    const getHeader = () =>
      screen
        .getByRole('heading', { name: 'Unified confirm' })
        .closest('[data-slot="dialog-header"]')

    expect(getHeader()?.className).not.toContain(TITLE_CLOSE_SPACE_CLASS)

    rerender(
      <Dialog open>
        <DialogContent size="confirm" showCloseButton>
          <DialogHeader>
            <DialogTitle>Unified confirm</DialogTitle>
            <DialogDescription>Description</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>
    )

    expect(getHeader()?.className).toContain(TITLE_CLOSE_SPACE_CLASS)
  })

  it('keeps title padding stable while busy so the dialog never resizes while open', () => {
    render(
      <Dialog open>
        <DialogContent busy>
          <DialogHeader>
            <DialogTitle>Busy dialog</DialogTitle>
            <DialogDescription>Working...</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>
    )

    const header = screen
      .getByRole('heading', { name: 'Busy dialog' })
      .closest('[data-slot="dialog-header"]')
    expect(header?.className).toContain(TITLE_CLOSE_SPACE_CLASS)
  })
})

describe('DialogContent initial focus-ring suppression', () => {
  it('suppresses the initial focus ring on open and clears it on Tab, arrow keys, or internal focus change', () => {
    const onKeyDownCapture = vi.fn()
    const onBlurCapture = vi.fn()

    const { unmount } = render(
      <Dialog open>
        <DialogContent
          size="confirm"
          initialFocus="cancel"
          onKeyDownCapture={onKeyDownCapture}
          onBlurCapture={onBlurCapture}
        >
          <DialogHeader>
            <DialogTitle>Update Orca first?</DialogTitle>
            <DialogDescription>New version is out.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogCancel>Cancel</DialogCancel>
            <button type="button">Update</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )

    const content = screen.getByRole('dialog')
    const cancel = screen.getByRole('button', { name: 'Cancel' })

    expect(content.hasAttribute('data-suppress-initial-focus-ring')).toBe(true)

    fireEvent.keyDown(cancel, { key: 'Enter' })
    expect(content.hasAttribute('data-suppress-initial-focus-ring')).toBe(true)

    fireEvent.blur(cancel, { relatedTarget: null })
    expect(content.hasAttribute('data-suppress-initial-focus-ring')).toBe(true)

    fireEvent.keyDown(cancel, { key: 'ArrowRight' })
    expect(content.hasAttribute('data-suppress-initial-focus-ring')).toBe(false)
    expect(onKeyDownCapture).toHaveBeenCalledTimes(2)
    unmount()

    fireEvent.pointerDown(document.body)

    render(
      <Dialog open>
        <DialogContent size="confirm" initialFocus="cancel" onBlurCapture={onBlurCapture}>
          <DialogHeader>
            <DialogTitle>Second open</DialogTitle>
            <DialogDescription>Focus move clears suppression.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogCancel>Cancel</DialogCancel>
            <button type="button">Update</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )

    const secondContent = screen.getByRole('dialog')
    const secondCancel = screen.getByRole('button', { name: 'Cancel' })
    const secondUpdate = screen.getByRole('button', { name: 'Update' })
    expect(secondContent.hasAttribute('data-suppress-initial-focus-ring')).toBe(true)

    fireEvent.blur(secondCancel, { relatedTarget: secondUpdate })
    expect(secondContent.hasAttribute('data-suppress-initial-focus-ring')).toBe(false)
    expect(onBlurCapture).toHaveBeenCalledTimes(2)
  })

  it('re-evaluates pointer vs keyboard modality across open={false} -> true -> false -> true on a persistent DialogContent wrapper', () => {
    const renderDialog = (open: boolean) => (
      <Dialog open={open}>
        <DialogContent size="confirm" initialFocus="cancel">
          <DialogHeader>
            <DialogTitle>Persistent wrapper</DialogTitle>
            <DialogDescription>Lifecycle check.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogCancel>Cancel</DialogCancel>
            <button type="button">Confirm</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )

    fireEvent.pointerDown(document.body)
    const { rerender } = render(renderDialog(false))

    // Keyboard open after mounting closed must keep the focus ring visible.
    fireEvent.keyDown(document.body, { key: 'Tab' })
    rerender(renderDialog(true))
    expect(screen.getByRole('dialog').hasAttribute('data-suppress-initial-focus-ring')).toBe(false)

    // Close and reopen by pointer: suppression must reset to active.
    rerender(renderDialog(false))
    fireEvent.pointerDown(document.body)
    rerender(renderDialog(true))
    const dialog = screen.getByRole('dialog')
    const cancel = screen.getByRole('button', { name: 'Cancel' })
    expect(dialog.hasAttribute('data-suppress-initial-focus-ring')).toBe(true)

    // Tab clears suppression, then close + pointer reopen suppresses again.
    fireEvent.keyDown(cancel, { key: 'Tab' })
    expect(dialog.hasAttribute('data-suppress-initial-focus-ring')).toBe(false)
    rerender(renderDialog(false))
    fireEvent.pointerDown(document.body)
    rerender(renderDialog(true))
    expect(screen.getByRole('dialog').hasAttribute('data-suppress-initial-focus-ring')).toBe(true)
  })

  it('does not suppress the focus ring when opened via keyboard navigation, and suppresses again after pointer input', () => {
    fireEvent.keyDown(document.body, { key: 'Tab' })

    const { unmount } = render(
      <Dialog open>
        <DialogContent size="confirm" initialFocus="cancel">
          <DialogHeader>
            <DialogTitle>Keyboard opened</DialogTitle>
            <DialogDescription>Ring stays visible.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogCancel>Cancel</DialogCancel>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )

    expect(screen.getByRole('dialog').hasAttribute('data-suppress-initial-focus-ring')).toBe(false)
    unmount()

    fireEvent.pointerDown(document.body)

    render(
      <Dialog open>
        <DialogContent size="confirm" initialFocus="cancel">
          <DialogHeader>
            <DialogTitle>Pointer opened</DialogTitle>
            <DialogDescription>Ring is suppressed until keyboard nav.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogCancel>Cancel</DialogCancel>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )

    expect(screen.getByRole('dialog').hasAttribute('data-suppress-initial-focus-ring')).toBe(true)
  })
})

describe('PopoverContent stacking inside elevated Dialog and Sheet layers', () => {
  it('elevates PopoverContent to z-[70] inside a Dialog opened from a Popover and respects caller z-index overrides', () => {
    render(
      <Popover open>
        <PopoverContent data-testid="outer-popover">
          <Dialog open>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Elevated dialog</DialogTitle>
                <DialogDescription>Opened from a popover.</DialogDescription>
              </DialogHeader>
              <Popover open>
                <PopoverContent data-testid="inner-popover">Inner popover</PopoverContent>
              </Popover>
              <Popover open>
                <PopoverContent data-testid="override-popover" className="z-[80]">
                  Override popover
                </PopoverContent>
              </Popover>
            </DialogContent>
          </Dialog>
        </PopoverContent>
      </Popover>
    )

    const outerClasses = screen.getByTestId('outer-popover').className.split(/\s+/)
    const dialogClasses = screen
      .getByRole('dialog', { name: 'Elevated dialog' })
      .className.split(/\s+/)
    const innerClasses = screen.getByTestId('inner-popover').className.split(/\s+/)
    const overrideClasses = screen.getByTestId('override-popover').className.split(/\s+/)

    expect(outerClasses).toContain('z-[60]')
    expect(dialogClasses).toContain('z-[65]')
    expect(innerClasses).toContain('z-[70]')
    expect(innerClasses).not.toContain('z-[60]')
    expect(overrideClasses).toContain('z-[80]')
    expect(overrideClasses).not.toContain('z-[70]')
    expect(overrideClasses).not.toContain('z-[60]')
  })

  it('elevates PopoverContent to z-[70] inside a Sheet opened from a Popover', () => {
    render(
      <Popover open>
        <PopoverContent>
          <Sheet open>
            <SheetContent>
              <SheetTitle>Elevated sheet</SheetTitle>
              <SheetDescription>Opened from a popover.</SheetDescription>
              <Popover open>
                <PopoverContent data-testid="sheet-inner-popover">Sheet popover</PopoverContent>
              </Popover>
            </SheetContent>
          </Sheet>
        </PopoverContent>
      </Popover>
    )

    const sheetClasses = screen
      .getByRole('dialog', { name: 'Elevated sheet' })
      .className.split(/\s+/)
    const innerClasses = screen.getByTestId('sheet-inner-popover').className.split(/\s+/)

    expect(sheetClasses).toContain('z-[65]')
    expect(innerClasses).toContain('z-[70]')
    expect(innerClasses).not.toContain('z-[60]')
  })

  it('keeps PopoverContent at z-[60] inside a regular top-level Dialog', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Top-level dialog</DialogTitle>
            <DialogDescription>Not opened from a popover.</DialogDescription>
          </DialogHeader>
          <Popover open>
            <PopoverContent data-testid="regular-dialog-popover">Dialog popover</PopoverContent>
          </Popover>
        </DialogContent>
      </Dialog>
    )

    const dialogClasses = screen
      .getByRole('dialog', { name: 'Top-level dialog' })
      .className.split(/\s+/)
    const popoverClasses = screen.getByTestId('regular-dialog-popover').className.split(/\s+/)

    expect(dialogClasses).toContain('z-50')
    expect(dialogClasses).not.toContain('z-[65]')
    expect(popoverClasses).toContain('z-[60]')
    expect(popoverClasses).not.toContain('z-[70]')
  })
})
