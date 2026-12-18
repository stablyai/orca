// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { RemoteEmulatorSharing } from './RemoteEmulatorSharing'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))
afterEach(cleanup)

it('refreshes the selected host and keeps saved access with its device as inventory changes', async () => {
  let inventory = [{ id: 'one', name: 'Tablet', backend: 'android' }]
  rpc.mockImplementation(async (_, method) => (method === 'emulator.listDevices' ? inventory : []))
  const target = { kind: 'environment', environmentId: 'build-host' } as const
  render(
    <RemoteEmulatorSharing
      target={target}
      hostName="Build host"
      settings={{ androidProjectDevices: { one: { mode: 'hidden' } } }}
      setAudience={async () => {}}
      updateSettings={async () => {}}
    />
  )
  await screen.findByText('Tablet')
  expect(screen.getByRole('heading', { name: 'Devices shared by Build host' })).toBeTruthy()
  inventory = [{ id: 'two', name: 'New handset', backend: 'android' }]
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  await screen.findByText('New handset')
  const saved = screen
    .getAllByRole('listitem')
    .find((row) => within(row).queryByText('Unavailable'))
  expect(saved && within(saved).getByText('Hidden from paired workspace pickers')).toBeTruthy()
  expect(screen.queryByText('Workspace access')).toBeNull()
  expect(
    rpc.mock.calls.filter(([, method]) => method === 'emulator.listDevices').map(([host]) => host)
  ).toEqual([target, target])
})
