// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { UpdateAvailableSimpleContent } from './UpdateAvailableCardContent'

afterEach(cleanup)

it('tells a copy that cannot replace itself how to update, without an Update button', () => {
  render(
    <UpdateAvailableSimpleContent
      version="1.4.280"
      onUpdate={() => {}}
      onClose={() => {}}
      externallyManaged
      externallyManagedReason="appimage-not-replaceable"
    />
  )

  expect(screen.getByText('Orca v1.4.280 is available.')).toBeTruthy()
  expect(screen.getByText(/This installation can't update itself automatically\./)).toBeTruthy()
  expect(screen.queryByText(/system package manager installed Orca/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Update' })).toBeNull()
})

it('keeps the package-manager guidance for distro packages', () => {
  render(
    <UpdateAvailableSimpleContent
      version="1.4.280"
      onUpdate={() => {}}
      onClose={() => {}}
      externallyManaged
    />
  )

  expect(screen.getByText('Orca v1.4.280 is ready.')).toBeTruthy()
  expect(screen.getByText(/Your system package manager installed Orca/)).toBeTruthy()
})
