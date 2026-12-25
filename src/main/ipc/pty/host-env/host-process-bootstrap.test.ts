import { expect, it } from 'vitest'
import {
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

it('drops Win32-OpenSSH POSIX_FD_STATE case-insensitively on Windows only', () => {
  const winEnv: NodeJS.ProcessEnv = {
    PATH: 'C:\\Windows\\System32',
    C28FC6F98A2C44ABBBD89D6A3037D0D9_posix_fd_state: 'stale',
    OTHER_POSIX_FD_STATE: 'keep'
  }
  withHostProcessBootstrap(
    'orcad-main',
    (host) => {
      dropInheritedWin32OpenSshPosixFdStateEnv(host, 'win32')
    },
    winEnv
  )
  expect(winEnv).toEqual({
    PATH: 'C:\\Windows\\System32',
    OTHER_POSIX_FD_STATE: 'keep'
  })

  const linuxEnv: NodeJS.ProcessEnv = {
    c28fc6f98a2c44abbbd89d6a3037d0d9_POSIX_FD_STATE: 'keep-on-posix'
  }
  withHostProcessBootstrap(
    'orcad-main',
    (host) => {
      dropInheritedWin32OpenSshPosixFdStateEnv(host, 'linux')
    },
    linuxEnv
  )
  expect(linuxEnv).toEqual({
    c28fc6f98a2c44abbbd89d6a3037d0d9_POSIX_FD_STATE: 'keep-on-posix'
  })
})
