import { describe, expect, it } from 'vitest'
import { isBackgroundFenced } from '../topod/wsl-topod-background-stop-fences'
import type { WslTopodConnection } from '../topod/wsl-topod-connection-types'
import { connectWslHostLiveness } from './wsl-host-liveness-connect'

function connection(distro: string): WslTopodConnection {
  return {
    distro,
    environmentId: `wsl:${distro}`,
    localPort: 4000,
    remotePort: 5000,
    fullVersion: '1.0.0',
    pid: 1,
    linuxUser: null,
    defaultLinuxUser: null,
    pairingOffer: '',
    deferredUpdate: null,
    close: async () => {}
  }
}

// E9: the arm after a no-boot connect's deploy runs under a held fence, or a terminate that killed
// its identity read (before any stop note) would let it open the watch and boot the distro again.
describe("the connector's liveness connect", () => {
  it('holds a background fence through a no-boot connect, arm included', async () => {
    let fenced: boolean | null = null
    await connectWslHostLiveness(
      {
        connect: async (distro) => {
          fenced = isBackgroundFenced(distro)
          return connection(distro)
        }
      },
      'NoBootDistro',
      { requireRunning: async () => true },
      true
    )
    expect(fenced).toBe(true)
    expect(isBackgroundFenced('NoBootDistro')).toBe(false)
  })

  it('holds none for a user connect, which may boot the distro', async () => {
    let fenced: boolean | null = null
    await connectWslHostLiveness(
      {
        connect: async (distro) => {
          fenced = isBackgroundFenced(distro)
          return connection(distro)
        }
      },
      'UserDistro',
      {},
      false
    )
    expect(fenced).toBe(false)
  })
})
