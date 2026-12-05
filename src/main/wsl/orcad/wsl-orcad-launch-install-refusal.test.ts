// #49559: the launch connect never installs a server; its refusal is quiet so the host stays neutral.
import { describe, expect, it } from 'vitest'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import {
  assertWslOrcadInstalled,
  isQuietConnectFailure,
  WslOrcadNotInstalledError
} from './wsl-orcad-connection-errors'
import { wslConnectDeploySpawns } from './wsl-orcad-connect-stop-fence'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: never dialed here
const transport = {} as OrcadHostTransport

describe('launch connect install refusal', () => {
  it('refuses, quietly, only when a connect that must not install finds no active server', () => {
    expect(() => assertWslOrcadInstalled('Ubuntu', true, null)).toThrow(WslOrcadNotInstalledError)
    expect(() => assertWslOrcadInstalled('Ubuntu', true, '1.0.0')).not.toThrow()
    expect(() => assertWslOrcadInstalled('Ubuntu', undefined, null)).not.toThrow()
    expect(isQuietConnectFailure(new WslOrcadNotInstalledError('Ubuntu'))).toBe(true)
  })

  it('carries the refusal into the deploy options of a no-boot connect', () => {
    const spawns = wslConnectDeploySpawns(
      'Ubuntu',
      transport,
      {},
      { requireRunning: async () => true, requireInstalled: true }
    )
    expect(spawns.options.requireInstalled).toBe(true)
    spawns.dispose()
    expect(wslConnectDeploySpawns('Ubuntu', transport, {}, {}).options.requireInstalled).toBe(
      undefined
    )
  })
})
