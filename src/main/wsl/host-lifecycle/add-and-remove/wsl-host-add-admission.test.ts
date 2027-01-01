import { describe, expect, it } from 'vitest'
import { admitWslHostDistro } from './wsl-host-add-admission'
import type { WslHostDistroCandidate } from '../wsl-host-distro-list'

const debian: WslHostDistroCandidate = {
  id: 'guid-1',
  name: 'Debian',
  version: 2,
  state: 'running'
}

describe('admitWslHostDistro', () => {
  it.each([
    { listed: 'nothing', candidates: [], errorCode: 'distroListUnavailable' },
    { listed: 'only another distro', candidates: [debian], errorCode: 'notRegistered' }
  ])('refuses with $errorCode when Windows lists $listed', ({ candidates, errorCode }) => {
    expect(
      admitWslHostDistro({
        requested: 'Ubuntu',
        candidates,
        alreadyAdded: () => false,
        startIfStopped: true
      })
    ).toMatchObject({ ok: false, errorCode })
  })
})
