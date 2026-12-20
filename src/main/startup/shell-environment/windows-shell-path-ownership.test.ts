import { expect, it } from 'vitest'
import { applyWindowsAppPath } from '../../pty/environment/windows-app-path'
import { fitWindowsPathSegments } from '../../../shared/shell/launch/windows-path-budget'
import { WindowsShellPathOwnership } from './windows-shell-path-ownership'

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
  ownership.apply(env, 'C:/profile;C:/tools;C:/tail;C:/extra-long')
  env.Path = 'C:/profile;"C:/TOOLS/";C:/tail;C:/extra-long'
  ownership.restore(env)
  expect(env.Path).toBe('C:/tools;C:/tail;C:/extra-long')
})
