import { expect, it } from 'vitest'
import {
  claimHostMallocTunables,
  dropInheritedOrcaIdentityEnv,
  withHostProcessBootstrap
} from './host-process-bootstrap'

it('rejects copied and expired tokens before changing the host environment', () => {
  const env = { ORCA_PANE_KEY: 'pane', ORCA_HOST_MALLOC_TUNABLES: 'host', GLIBC_TUNABLES: 'host' }
  const original = { ...env }
  const expired = withHostProcessBootstrap(
    'daemon-entry',
    (host) => {
      expect(() => dropInheritedOrcaIdentityEnv({ ...host })).toThrow()
      expect(() => claimHostMallocTunables({ ...host })).toThrow()
      return host
    },
    env
  )
  expect(() => dropInheritedOrcaIdentityEnv(expired)).toThrow()
  expect(() => claimHostMallocTunables(expired)).toThrow()
  expect(env).toEqual(original)
})
