// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
import { useAppStore } from '../../../store/index'
import { reconcileRetainedUpdateTarget } from '../../../store/slices/ui/retained-update-target'
import { UpdateCard } from './UpdateCard'

const initialState = useAppStore.getState()
const initialApi = window.api

afterEach(() => {
  cleanup()
  useAppStore.setState(initialState, true)
  Object.assign(window, { api: initialApi })
})

it('shows only the install failure reason, without the Electron IPC wrapper', async () => {
  const downloaded: UpdateStatus = { state: 'downloaded', version: '1.5.0' }
  const quitAndInstall = vi
    .fn()
    .mockRejectedValue(
      new Error(
        "Error invoking remote method 'updater:quitAndInstall': Error: installer is locked by another process"
      )
    )
  Object.assign(window, { api: { updater: { quitAndInstall } } })
  useAppStore.setState({
    updateStatus: downloaded,
    retainedUpdateTarget: reconcileRetainedUpdateTarget(null, downloaded),
    updateCardCollapsed: false,
    dismissedUpdateVersion: null,
    updateReassuranceSeen: true
  })

  render(<UpdateCard />)
  fireEvent.click(screen.getByRole('button', { name: 'Restart to Update' }))

  fireEvent.click(await screen.findByRole('button', { name: 'Show details' }))

  expect(screen.getByText('installer is locked by another process')).toBeTruthy()
  expect(quitAndInstall).toHaveBeenCalledTimes(1)
  expect(screen.queryByText(/Error invoking remote method/)).toBeNull()
})
