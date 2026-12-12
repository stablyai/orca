import { afterEach, expect, it, vi } from 'vitest'
import {
  getLocalOrcaCodexHomeEnvKeysToDelete,
  stripInheritedOrcaCodexHomeOverride
} from './codex-home'
import { removeInheritedHomeEnvironmentAliases } from '../../../../shared/shell/launch/environment-overlay'

afterEach(() => vi.restoreAllMocks())

it('limits inherited-alias replacement to Windows home selectors and leaves PATH casing alone', () => {
  const input = { Home: '/synthetic/old', UserProfile: '/synthetic/old', Path: '/synthetic/bin' }
  const windows = { ...input }
  removeInheritedHomeEnvironmentAliases(
    windows,
    { HOME: '/synthetic/new', USERPROFILE: '/synthetic/new', PATH: '/synthetic/new-bin' },
    'win32'
  )
  expect(windows).toEqual({ Path: '/synthetic/bin' })
  const posix = { ...input }
  removeInheritedHomeEnvironmentAliases(
    posix,
    { HOME: '/synthetic/new', USERPROFILE: '/synthetic/new' },
    'linux'
  )
  expect(posix).toEqual(input)
})

it('removes owned Windows aliases while preserving a distinct user home and POSIX casing', () => {
  const inherited = process.env
  process.env = {}
  try {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const owned = {
      orCa_CodeX_Home: 'C:\\synthetic\\managed',
      coDex_Home: 'C:\\synthetic\\managed'
    }
    expect(getLocalOrcaCodexHomeEnvKeysToDelete(owned)).toEqual(['ORCA_CODEX_HOME', 'CODEX_HOME'])
    stripInheritedOrcaCodexHomeOverride(owned)
    expect(owned).toEqual({})
    const user = { orCa_CodeX_Home: 'C:\\synthetic\\managed', coDex_Home: 'C:\\synthetic\\user' }
    expect(getLocalOrcaCodexHomeEnvKeysToDelete(user)).toEqual(['ORCA_CODEX_HOME'])
    stripInheritedOrcaCodexHomeOverride(user)
    expect(user).toEqual({ coDex_Home: 'C:\\synthetic\\user' })
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    const posix = { orCa_CodeX_Home: '/synthetic/managed', CODEX_HOME: '/synthetic/managed' }
    stripInheritedOrcaCodexHomeOverride(posix)
    expect(posix).toEqual({
      orCa_CodeX_Home: '/synthetic/managed',
      CODEX_HOME: '/synthetic/managed'
    })
  } finally {
    process.env = inherited
  }
})
