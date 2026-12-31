import { expect, it } from 'vitest'
import { hostsRuntimeChildren } from './orcad-runtime-children'

// Security: elsewhere a paired client could mint itself further full-access devices.
it('mints runtime children only on an orcad another Orca launched', () => {
  const managed = { ORCA_ORCAD_MANAGED_ACTIVATION_ROOT: '/home/dev/.orca-remote' }
  expect(hostsRuntimeChildren({}, 'linux')).toBe(false)
  expect(hostsRuntimeChildren({ WSL_DISTRO_NAME: 'Ubuntu' }, 'linux')).toBe(false)
  expect(hostsRuntimeChildren(managed, 'linux')).toBe(true)
  // The WSL marker alone, outside WSL, proves nothing.
  expect(hostsRuntimeChildren({ ...managed, ORCA_WSL_ORCAD_HOST: '1' }, 'linux')).toBe(false)
  expect(
    hostsRuntimeChildren({ ORCA_WSL_ORCAD_HOST: '1', WSL_DISTRO_NAME: 'Ubuntu' }, 'linux')
  ).toBe(true)
})
