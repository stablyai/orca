import { expect, it, vi } from 'vitest'

const fake = vi.hoisted((): { error: unknown } => ({ error: null }))

vi.mock('../snapshot/branch-ref-snapshot', () => ({
  searchBranchRefSnapshot: async () => {
    if (fake.error) {
      throw fake.error
    }
    return []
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

it('surfaces any other snapshot failure instead of an empty branch list', async () => {
  const error = new Error('git failed')
  fake.error = error
  await expect(searchBaseRefDetails('/repo', 'ma')).rejects.toBe(error)
})

it('answers an empty list when the snapshot succeeds with no matching refs', async () => {
  fake.error = null
  expect(await searchBaseRefDetails('/repo', 'ma')).toEqual([])
})
