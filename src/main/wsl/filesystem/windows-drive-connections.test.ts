import { afterEach, expect, it, vi } from 'vitest'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '../../../shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '../../../shared/secure-storage/windows-security-addon.test-fixture'
import { readWindowsDriveConnections } from './windows-drive-connections'

afterEach(() => resetWindowsSecurityLoadForTests())

it('stops waiting for a hung lookup, and starts no second one beside it', async () => {
  let answer: (shares: (string | null)[]) => void = () => undefined
  const lookup = vi.fn(
    (_letters: string) => new Promise<(string | null)[]>((resolve) => (answer = resolve))
  )
  setWindowsSecurityForTests({ ...createFakeWindowsSecurity(), driveConnectionsAsync: lookup })

  expect((await readWindowsDriveConnections(['Q'], 1)).size).toBe(0)
  expect((await readWindowsDriveConnections(['Q'], 1)).size).toBe(0)
  expect(lookup).toHaveBeenCalledTimes(1)

  answer([null])
  await Promise.resolve()
  lookup.mockResolvedValue(['\\\\wsl.localhost\\Ubuntu', null])
  await vi.waitFor(async () =>
    expect([...(await readWindowsDriveConnections(['Q', 'R']))]).toEqual([
      ['Q', { share: '\\\\wsl.localhost\\Ubuntu' }],
      ['R', 'unnamed']
    ])
  )
})
