import { expect, it } from 'vitest'
import { stampRuntimeSourceEnv } from '#shared/remote-runtime/host-catalog/runtime-source-env'
import {
  bootstrapHostProcess,
  claimHostMallocTunables,
  dropInheritedOrcaIdentityEnv,
  dropInheritedWin32OpenSshPosixFdStateEnv,
  withHostProcessBootstrap
} from './host-process-bootstrap'

it('rejects copied and expired tokens before changing the host environment', () => {
  const env = {
    ORCA_PANE_KEY: 'pane',
    ORCA_HOST_MALLOC_TUNABLES: 'host',
    GLIBC_TUNABLES: 'host',
    c28fc6f98a2c44abbbd89d6a3037d0d9_POSIX_FD_STATE: 'stale'
  }
  const original = { ...env }
  const expired = withHostProcessBootstrap(
    'daemon-entry',
    (host) => {
      expect(() => dropInheritedOrcaIdentityEnv({ ...host })).toThrow()
      expect(() => claimHostMallocTunables({ ...host })).toThrow()
      expect(() => dropInheritedWin32OpenSshPosixFdStateEnv({ ...host }, 'win32')).toThrow()
      return host
    },
    env
  )
  expect(() => dropInheritedOrcaIdentityEnv(expired)).toThrow()
  expect(() => claimHostMallocTunables(expired)).toThrow()
  expect(() => dropInheritedWin32OpenSshPosixFdStateEnv(expired, 'win32')).toThrow()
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

it('drops Win32-OpenSSH POSIX_FD_STATE case-insensitively on Windows only', () => {
  const winEnv: NodeJS.ProcessEnv = {
    PATH: 'C:\\Windows\\System32',
    C28FC6F98A2C44ABBBD89D6A3037D0D9_posix_fd_state: 'stale',
    ORCA_CUSTOM_HOOK_PATH: '/hook/custom/claude/work',
    OTHER_POSIX_FD_STATE: 'keep'
  }
  bootstrapHostProcess('orcad-main', winEnv, 'win32')
  expect(winEnv).toEqual({
    PATH: 'C:\\Windows\\System32',
    OTHER_POSIX_FD_STATE: 'keep'
  })

  const linuxEnv: NodeJS.ProcessEnv = {
    c28fc6f98a2c44abbbd89d6a3037d0d9_POSIX_FD_STATE: 'keep-on-posix'
  }
  bootstrapHostProcess('orcad-main', linuxEnv, 'linux')
  expect(linuxEnv).toEqual({
    c28fc6f98a2c44abbbd89d6a3037d0d9_POSIX_FD_STATE: 'keep-on-posix'
  })
})
