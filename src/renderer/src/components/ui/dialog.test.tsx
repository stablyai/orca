// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './dialog'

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
