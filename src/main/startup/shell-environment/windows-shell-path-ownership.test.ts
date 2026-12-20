import { expect, it } from 'vitest'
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
})
