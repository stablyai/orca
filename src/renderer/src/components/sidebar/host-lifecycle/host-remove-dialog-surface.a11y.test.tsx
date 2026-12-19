// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('./ssh-host-remove-resolution', () => ({
  resolveSshHostRemoval: () => ({
    targetId: 'host-1',
    workspaceWorktreeIds: ['w1', 'w2'],
    hostRepoIds: [],
    workspaceCount: 2
  })
}))

import { HostRemoveDialog } from './HostRemoveDialogSurface'

afterEach(cleanup)

it('names the Advanced delete-workspaces switch', () => {
  render(
    <HostRemoveDialog
      open
      onOpenChange={() => {}}
      hostId="ssh:host-1"
      label="Dev box"
      target={{ kind: 'ssh', targetId: 'host-1' }}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))

  expect(
    screen.getByRole('switch', { name: 'Also remove these 2 workspaces from Orca' })
  ).toBeTruthy()
})
