import { afterEach, describe, expect, it } from 'vitest'
import type { PairingOffer } from '#shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { WslHostDeploymentRecord } from '#shared/remote-runtime/host-store/wsl-host-deployment-store'
import { pinnedWslHostLinuxUser, pinWslHostLinuxUsers } from '../../orcad/wsl-orcad-host-user'
import { recoverWslOrcad } from '../../orcad/liveness/wsl-orcad-liveness-recovery'
import { WslOrcadReconnectBackoff } from '../../orcad/connection/wsl-orcad-reconnect-backoff'
import { UNVERIFIABLE_ORCAD_TERMINAL_CENSUS } from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { OrcadManagedIdentityError } from '../../../managed-server/lifecycle/orcad-managed-tunnel-identity'
import { accountHoldingKey, connectAsPairedWslAccount } from './wsl-host-account-migration'
const offer: PairingOffer = {
  v: 2,
  endpoint: 'ws://127.0.0.1:41000',
  publicKeyB64: Buffer.alloc(32, 1).toString('base64'),
  deviceToken: 'device-token',
  pairedDeviceId: 'paired-client'
}
const record: WslHostDeploymentRecord = {
  kind: 'wsl',
  distro: 'Ubuntu-24.04',
  localPort: 41000,
  remotePort: 6800,
  environmentId: 'wsl:ubuntu-24.04',
  createdAt: 1
}

// #49180: an unpinned host whose default user changed waits on the user's Connect.
describe('a WSL host whose default account no longer serves its pairing', () => {
  it('keeps backing off on a guessed foreign answer but stops on a sealed one', async () => {
    const run = async (error: Error): Promise<number> => {
      let attempts = 0
      await recoverWslOrcad(
        {
          distro: 'Ubuntu-24.04',
          backoff: new WslOrcadReconnectBackoff(() => 0),
          now: () => 0,
          current: () => true,
          wait: async () => {},
          publish: () => {},
          ensure: async () => {
            attempts += 1
            throw error
          },
          collectCensus: async () => UNVERIFIABLE_ORCAD_TERMINAL_CENSUS,
          arm: async () => {},
          readRunning: async () => ({ status: 'confirmed', distros: ['Ubuntu-24.04'] })
        },
        'orcad-exited'
      )
      return attempts
    }
    // A bridge port briefly answered by something else during a restart: not proof.
    expect(
      await run(OrcadManagedIdentityError.foreignPort(6800, 'status.get failed'))
    ).toBeGreaterThan(1)
    expect(await run(OrcadManagedIdentityError.foreignPort(6800, 'closed 4003', true))).toBe(1)
  })
})

describe('pinning the account behind an unpinned host', () => {
  afterEach(() => pinWslHostLinuxUsers([]))

  it('pins only the one account whose orcad holds the paired key', () => {
    const keys = 'root AAAA\nqauser BBBB\n'
    expect(accountHoldingKey(keys, 'AAAA')).toBe('root')
    expect(accountHoldingKey(keys, 'CCCC')).toBeNull()
    expect(accountHoldingKey(`${keys}bob AAAA\n`, 'AAAA')).toBeNull()
    expect(accountHoldingKey('-x AAAA\n', 'AAAA')).toBeNull()
  })

  it('saves the pin only after the connect as that account verified it', async () => {
    const saved: unknown[] = []
    const persist = async (...args: unknown[]): Promise<void> => void saved.push(args)
    const failing = connectAsPairedWslAccount(
      '/user-data',
      record,
      { linuxUser: 'root', offer },
      async () => {
        expect(pinnedWslHostLinuxUser(record.distro)).toBe('root')
        throw new Error('identity mismatch')
      },
      persist
    )
    await expect(failing).rejects.toThrow('identity mismatch')
    expect(saved).toEqual([])
    expect(pinnedWslHostLinuxUser(record.distro)).toBeUndefined()

    await connectAsPairedWslAccount(
      '/user-data',
      record,
      { linuxUser: 'root', offer },
      async () => {},
      persist
    )
    expect(saved).toMatchObject([['/user-data', record.environmentId, { linuxUser: 'root' }]])
    // Kept in memory past the trial, so the holder and liveness stay on root until the next read.
    expect(pinnedWslHostLinuxUser(record.distro)).toBe('root')
  })
})
