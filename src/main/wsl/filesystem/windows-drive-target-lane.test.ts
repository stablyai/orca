import { afterEach, expect, it } from 'vitest'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '../../../shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '../../../shared/secure-storage/windows-security-addon.test-fixture'
import { readWindowsDriveConnections, readWindowsDriveTarget } from './windows-drive-connections'

afterEach(() => resetWindowsSecurityLoadForTests())

it('says where a local disk leads while the lookup of a dead network drive hangs', async () => {
  let give: (shares: (string | null)[]) => void = () => undefined
  const hung = new Promise<(string | null)[]>((resolve) => (give = resolve))
  setWindowsSecurityForTests({
    ...createFakeWindowsSecurity(),
    driveConnectionsAsync: async (letters: string) => (letters === 'Q' ? hung : ['D:'])
  })
  expect((await readWindowsDriveConnections(['Q'], 1)).get('Q')).toBe('unanswered')
  await expect(readWindowsDriveTarget('D')).resolves.toBe('D:')
  give([null])
  await hung
})
