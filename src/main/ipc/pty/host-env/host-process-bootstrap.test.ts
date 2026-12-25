import { expect, it } from 'vitest'
import { stampRuntimeSourceEnv } from '../../../../shared/remote-runtime/host-catalog/runtime-source-env'
import {
  claimHostMallocTunables,
  dropInheritedOrcaIdentityEnv,
  withHostProcessBootstrap
} from './host-process-bootstrap'
import { stripInheritedOrcaIdentityEnv } from './inherited-orca-identity-env'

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

it('sanitizes a fresh Windows child map and keeps standalone user shim overrides', () => {
  const env = Object.freeze({
    Orca_Pane_Key: 'pane',
    orca_agent_teams_team_id: 'team',
    Orca_Agent_Teams_Shim_Bin: 'shim',
    PaTh: 'bin'
  })
  expect(stripInheritedOrcaIdentityEnv(env, 'win32')).toEqual({ PaTh: 'bin' })
  const override = { Orca_Agent_Teams_Shim_Bin: 'mine' }
  const child = stripInheritedOrcaIdentityEnv(override, 'win32')
  expect(child).toEqual(override)
  expect(child).not.toBe(override)
  expect(stripInheritedOrcaIdentityEnv(env, 'linux')).toEqual(env)
})
