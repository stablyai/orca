import { expect, it } from 'vitest'
import { resolveInheritedZdotdir } from './zsh-wrapper-dir-ownership'

it.skipIf(process.platform === 'win32')('preserves a root ZDOTDIR', () => {
  expect(resolveInheritedZdotdir({ ZDOTDIR: '/' })).toBe('/')
})
