// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  closeWslHostSetAsideDialog,
  openWslHostSetAsideDialog
} from '@/runtime/hosts/wsl/wsl-host-set-aside'
import { WslHostSetAsideDialogHost } from './WslHostSetAsideDialogHost'

afterEach(() => {
  cleanup()
  closeWslHostSetAsideDialog()
  vi.unstubAllGlobals()
})

it('asks main to set files aside only once the user confirms', () => {
  // Never settles: what follows a finished connect is not under test.
  const connect = vi.fn(() => new Promise<void>(() => {}))
  vi.stubGlobal('api', { runtimeEnvironments: { wslHosts: { connect } } })
  openWslHostSetAsideDialog({ environmentId: 'wsl:Ubuntu', distro: 'Ubuntu' })
  render(<WslHostSetAsideDialogHost />)
  expect(connect).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Set aside and connect' }))
  expect(connect).toHaveBeenCalledExactlyOnceWith({
    environmentId: 'wsl:Ubuntu',
    setAsideLeftovers: true,
    withdrawPendingRemoval: false
  })
})
