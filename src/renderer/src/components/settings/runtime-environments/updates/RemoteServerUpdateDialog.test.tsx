// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  AUTOMATIC_SUPPORT,
  stubRemoteServerApi,
  type FakeRemoteServer
} from '@/store/slices/runtime-host-updates/remote-server-updates-test-fixture'
import { RemoteServerUpdateDialog } from './RemoteServerUpdateDialog'

function server(id: string, fields: Partial<FakeRemoteServer> = {}): FakeRemoteServer {
  return {
    id,
    appVersion: '1.4.280',
    runtimeId: `runtime-${id}`,
    support: AUTOMATIC_SUPPORT,
    updater: [],
    ...fields
  }
}

// The store is shared by every test in this runner; put back what each case changed.
const initialStoreState = useAppStore.getState()
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState(initialStoreState, true)
})

/** Opens the dialog the way the app does; its own refresh reads the stubbed servers. */
async function openDialog(): Promise<void> {
  useAppStore.setState({ remoteServerUpdateDialogOpen: true })
  render(<RemoteServerUpdateDialog />)
  await vi.waitFor(() => expect(useAppStore.getState().remoteServerUpdatesChecking).toBe(false))
  await screen.findAllByText(/than this app|Matches this app|Update available/)
}

it('opens without a check: parity badges, an Update action for an older server, never "up to date"', async () => {
  const checks = stubRemoteServerApi(
    [
      server('same'),
      server('older', { appVersion: '1.4.261' }),
      server('newer', { appVersion: '1.4.290' })
    ],
    '1.4.280'
  )

  await openDialog()

  expect(screen.getByText('Matches this app')).toBeTruthy()
  expect(screen.getByText('Newer than this app')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Update server' })).toBeTruthy()
  expect(screen.queryByText(/up to date/i)).toBeNull()
  expect(checks).not.toHaveBeenCalled()
})

it('shows what the server updater said after a check, and keeps it when the dialog reopens', async () => {
  stubRemoteServerApi(
    [
      server('quiet', { updater: [{ state: 'not-available' }] }),
      server('held', {
        updater: [
          {
            state: 'not-available',
            delayedUpdate: {
              version: '1.4.281-rc.2',
              releasedAt: '2026-11-25T00:00:00.000Z',
              availableAt: '2026-12-02T12:00:00.000Z',
              delayDays: 7
            }
          }
        ]
      })
    ],
    '1.4.280'
  )
  await useAppStore.getState().refreshRemoteServerUpdates({})

  await openDialog()

  expect(screen.getByText('This server’s updater offered no update.')).toBeTruthy()
  expect(
    screen.getByText(
      /This server’s update delay holds Orca 1\.4\.281-rc\.2\. It becomes eligible on /
    )
  ).toBeTruthy()
  expect(screen.queryByText(/up to date/i)).toBeNull()
})
