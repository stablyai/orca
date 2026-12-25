import { expect, it, vi } from 'vitest'
import {
  applyWindowsAppPath,
  readWindowsDiscoveryPath
} from '../../pty/environment/windows-app-path'
import { fitWindowsPathSegments } from '../../../shared/shell/launch/windows-path-budget'
import { WindowsShellPathOwnership, mergeShellPathSegments } from './windows-shell-path-ownership'

it('restores a capped baseline without growing it when Registry refresh reintroduces dropped entries', () => {
  const ownership = new WindowsShellPathOwnership()
  const env = { Path: 'C:\\tools;C:\\tail' }

  for (let i = 0; i < 3; i++) {
    const retained = fitWindowsPathSegments(['C:\\profile', ...env.Path.split(';')], {
      maxChars: 19
    })
    ownership.apply(env, retained.join(';'))
    env.Path += ';C:\\tail;C:\\new'
    ownership.restore(env)

    expect(env.Path).toBe('C:\\tools;C:\\tail;C:\\new')
  }
  ownership.apply(env, 'C:/profile;C:/tools;C:/tail;C:/new')
  env.Path = 'C:/profile;C:/tail;C:/new'
  ownership.restore(env)
  expect(env.Path).toBe('C:\\tail;C:\\new')
  ownership.apply(env, 'C:/profile')
  env.Path = ''
  ownership.restore(env)
  expect(env.Path).toBe('')

  env.Path = 'C:/tools;C:/tail'
  applyWindowsAppPath(env, `${'x'.repeat(30_690)};C:/tools;C:/tail`, { platform: 'win32' })
  ownership.apply(env, env.Path, 'C:/tools;C:/tail')
  applyWindowsAppPath(env, `${'x'.repeat(30_690)};C:/tools;C:/extra-long;C:/tail`, {
    platform: 'win32'
  })
  expect(env.Path.split(';').at(-1)).toBe('C:/extra-long')
  ownership.restore(env)
  expect(env.Path).toBe('C:/tools;C:/tail;C:/extra-long')
})

it('retains startup-only tail directories in discovery PATH across shell merge and restore', () => {
  const originalPlatform = process.platform
  const originalPath = process.env.Path
  const originalPATH = process.env.PATH
  const tailDir = `C:\\startup-tail\\${'z'.repeat(120)}\\bin`
  const startupLongPath = [
    ...Array.from(
      { length: 340 },
      (_, i) => `C:\\vendor\\dir-${String(i).padStart(3, '0')}\\${'a'.repeat(80)}`
    ),
    tailDir
  ].join(';')
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    delete process.env.PATH
    applyWindowsAppPath(process.env, startupLongPath, { platform: 'win32' })
    expect(process.env.Path).not.toContain(tailDir)
    expect(readWindowsDiscoveryPath(process.env, 'win32')).toContain(tailDir)

    const ownership = new WindowsShellPathOwnership()
    mergeShellPathSegments(['C:\\shell-added\\bin'], ownership)
    expect(process.env.Path).toContain('C:\\shell-added\\bin')
    expect(readWindowsDiscoveryPath(process.env, 'win32')).toContain(tailDir)

    ownership.restore(process.env)
    expect((process.env.Path ?? '').length).toBeLessThanOrEqual(30_720)
    expect(process.env.Path).not.toContain('C:\\shell-added\\bin')
    expect(readWindowsDiscoveryPath(process.env, 'win32')).toContain(tailDir)
  } finally {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
    if (originalPath === undefined) {
      delete process.env.Path
    } else {
      process.env.Path = originalPath
    }
    if (originalPATH === undefined) {
      delete process.env.PATH
    } else {
      process.env.PATH = originalPATH
    }
  }
})

it.skipIf(process.platform === 'win32')(
  'keeps the POSIX Path fallback while writing shell order to PATH',
  () => {
    try {
      vi.stubEnv('PATH', undefined)
      vi.stubEnv('Path', '/fixture/legacy:/fixture/user')
      mergeShellPathSegments(['/fixture/shell'], new WindowsShellPathOwnership())
      expect(process.env.PATH).toBe('/fixture/shell:/fixture/legacy:/fixture/user')
    } finally {
      vi.unstubAllEnvs()
    }
  }
)
