// A relative path Git prints (a gitdir file's target) must reach the same file on a WSL UNC root.
import { afterEach, describe, expect, it } from 'vitest'
import { hostGitPath } from './resolve-nested-repo-path'

const realPlatform = process.platform
const setPlatform = (platform: NodeJS.Platform) =>
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })

afterEach(() => setPlatform(realPlatform))

describe('hostGitPath for a relative gitdir target', () => {
  it('spells Linux-only name characters as WSL UNC stand-ins on Windows', () => {
    setPlatform('win32')
    expect(
      hostGitPath(
        '../.git/modules/module:name',
        '\\\\wsl.localhost\\Ubuntu\\home\\u\\repo\\sub',
        {}
      )
    ).toBe('\\\\wsl.localhost\\Ubuntu\\home\\u\\repo\\.git\\modules\\modulename')
  })

  // node:path is bound to the host, so only a real POSIX host joins POSIX-style.
  it.skipIf(realPlatform === 'win32')('keeps the name unchanged on POSIX', () => {
    setPlatform('linux')
    expect(hostGitPath('../.git/modules/module:name', '/home/u/repo/sub', {})).toBe(
      '/home/u/repo/.git/modules/module:name'
    )
  })
})
