// #54432: a WSL host row nothing dialed yet reads muted "Not connected".
import { describe, expect, it } from 'vitest'
import { getWslHostRowDetail } from './wsl-host-row-status'

const t = (_key: string, fallback: string) => fallback

describe('WSL host row detail', () => {
  it('says Not connected only when the row is disconnected with no status of its own', () => {
    expect(getWslHostRowDetail(undefined, t, true)).toBe('WSL distro · Not connected')
    expect(getWslHostRowDetail(undefined, t)).toBe('WSL distro')
    expect(
      getWslHostRowDetail(
        { environmentId: 'w', distro: 'Ubuntu', state: 'failed', detail: null },
        t,
        true
      )
    ).toBe('WSL distro · Failed to start')
  })
})
