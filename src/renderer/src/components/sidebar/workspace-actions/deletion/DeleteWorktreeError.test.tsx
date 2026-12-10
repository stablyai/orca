// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { DeleteWorktreeError } from './DeleteWorktreeError'

afterEach(cleanup)

it('keeps "The parent was not deleted." in the visible alert when detaching children fails', () => {
  const message =
    "Could not detach all child workspaces. The parent was not deleted. Couldn't keep fix-scroll: another window changed workspaces."
  render(<DeleteWorktreeError message={message} rawMessage={message} canForceDelete={false} />)
  expect(screen.getByText(message)).toBeTruthy()
  expect(screen.queryByText('Show details')).toBeNull()
})
