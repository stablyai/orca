// @vitest-environment happy-dom

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { RemoteServerUpdateDialog } from './RemoteServerUpdateDialog'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

const rawError =
  'Could not connect to the remote Orca runtime at ws://192.0.2.10:6768/ws. If the server is on another network, connect both devices to Tailscale.'

const offlineServer: RemoteServerUpdateEntry = {
  environmentId: 'env-1',
  name: 'lab-runner',
  phase: 'offline',
  currentVersion: null,
  targetVersion: null,
  progress: null,
  runtimeId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  support: null,
  error: rawError
}

it('shows one short line for an offline server and keeps the raw error behind Show details', () => {
  useAppStore.setState({
    remoteServerUpdates: new Map([[offlineServer.environmentId, offlineServer]]),
    remoteServerUpdateDialogOpen: true,
    refreshRemoteServerUpdates: async () => {}
  })
  render(
    <TooltipProvider>
      <RemoteServerUpdateDialog />
    </TooltipProvider>
  )

  expect(screen.getByText('Orca couldn’t reach this server.')).toBeTruthy()
  expect(screen.queryByText(rawError)).toBeNull()

  const toggle = screen.getByRole('button', { name: 'Show details' })
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  act(() => toggle.click())
  expect(screen.getByText(rawError)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Hide details' }).getAttribute('aria-expanded')).toBe(
    'true'
  )
})
