import { expect, it } from 'vitest'
import { stampRuntimeSourceEnv } from '#shared/remote-runtime/host-catalog/runtime-source-env'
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

it('keeps serve GPU controls while dropping inherited pane identity', () => {
  const env: NodeJS.ProcessEnv = {
    ORCA_PANE_KEY: 'pane',
    ORCA_HOST_MALLOC_TUNABLES: 'host',
    GLIBC_TUNABLES: 'host',
    ORCA_RUNTIME_SOURCE_ID: 'source-id',
    ORCA_RUNTIME_SOURCE_INCARNATION: 'incarnation',
    ORCA_SERVE_GPU: '1',
    ORCA_DISABLE_GPU: '0',
    PATH: '/usr/bin'
  }
  withHostProcessBootstrap(
    'orcad-main',
    (host) => {
      claimHostMallocTunables(host)
      dropInheritedOrcaIdentityEnv(host)
    },
    env
  )
  stampRuntimeSourceEnv(env, null)
  expect(env).toEqual({ ORCA_SERVE_GPU: '1', ORCA_DISABLE_GPU: '0', PATH: '/usr/bin' })
})
