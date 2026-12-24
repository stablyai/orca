// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { WslHostDeferredUpdate } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { WslHostDeferredUpdateButton } from './WslHostDeferredUpdateButton'

afterEach(cleanup)

const deferred = (extra: Partial<WslHostDeferredUpdate> = {}): WslHostDeferredUpdate => ({
  candidateVersion: '2.0.0',
  code: 'orcad_update_terminal_census_unavailable',
  reason: 'deferred',
  forceable: true,
  incumbentVersion: '1.0.0',
  ...extra
})

function clickUpdate(update: WslHostDeferredUpdate) {
  const onUpdate = vi.fn()
  const onConfirmFirst = vi.fn()
  render(
    <WslHostDeferredUpdateButton
      deferred={update}
      disabled={false}
      onUpdate={onUpdate}
      onConfirmFirst={onConfirmFirst}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: 'Update' }))
  return { onUpdate, onConfirmFirst }
}

// Plain Update re-defers over a stopped server, so its Update opens the row's Update anyway confirm (#52171).
it('opens the confirm for a server that stopped and could not restart', () => {
  const { onUpdate, onConfirmFirst } = clickUpdate(deferred({ incumbentStopped: true }))
  expect(onConfirmFirst).toHaveBeenCalledOnce()
  expect(onUpdate).not.toHaveBeenCalled()
})

it('sends a plain Update for any other deferral', () => {
  const { onUpdate, onConfirmFirst } = clickUpdate(deferred())
  expect(onUpdate).toHaveBeenCalledWith({ intent: 'update' })
  expect(onConfirmFirst).not.toHaveBeenCalled()
})
