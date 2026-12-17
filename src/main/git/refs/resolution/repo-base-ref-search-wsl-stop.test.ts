import { expect, it, vi } from 'vitest'

const fake = vi.hoisted((): { error: unknown } => ({ error: null }))

vi.mock('../snapshot/branch-ref-snapshot', () => ({
  searchBranchRefSnapshot: async () => {
    throw fake.error
  },
  snapshotRemoteNames: async () => []
}))

import { WslDistroStoppedError } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { searchBaseRefDetails } from './repo-base-ref-search'

it('surfaces a stopped WSL distro instead of an empty branch list', async () => {
  fake.error = new WslDistroStoppedError('Ubuntu')
  await expect(
    searchBaseRefDetails('\\\\wsl.localhost\\Ubuntu\\repo', 'ma')
  ).rejects.toBeInstanceOf(WslDistroStoppedError)
})

it('still answers an empty list for any other snapshot failure', async () => {
  fake.error = new Error('git failed')
  expect(await searchBaseRefDetails('/repo', 'ma')).toEqual([])
})
