// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from './dialog'

afterEach(cleanup)

describe('DialogTitle close-button spacing', () => {
  it('reserves right padding on the title (not the description) when the close button is shown', () => {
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
    const description = screen.getByText('Deleted chats cannot be recovered.')

    expect(title.className).toContain('pr-8')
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

    expect(screen.getByRole('heading', { name: 'No close button' }).className).not.toContain('pr-8')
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

    expect(screen.getByRole('heading', { name: 'Unified confirm' }).className).not.toContain('pr-8')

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

    expect(screen.getByRole('heading', { name: 'Unified confirm' }).className).toContain('pr-8')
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

    expect(screen.getByRole('heading', { name: 'Busy dialog' }).className).toContain('pr-8')
  })
})
