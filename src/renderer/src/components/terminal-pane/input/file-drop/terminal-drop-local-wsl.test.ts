import { describe, expect, it } from 'vitest'
import { toLocalWslDropPath } from './terminal-drop-local-wsl'

describe('toLocalWslDropPath', () => {
  it.each([
    ['C:\\Users\\me\\My Docs\\a b.txt', '/mnt/c/Users/me/My Docs/a b.txt'],
    ['D:\\', '/mnt/d/'],
    ['C:/x/y.txt', '/mnt/c/x/y.txt'],
    ['C:\\x\\a\uF05Cb.txt', '/mnt/c/x/a\\b.txt'],
    ['\\\\wsl$\\Ubuntu\\home\\me\\a.txt', '/home/me/a.txt'],
    ['\\\\wsl.localhost\\Ubuntu\\home\\me\\a.txt', '/home/me/a.txt'],
    ['/home/me/a.txt', '/home/me/a.txt']
  ])('maps %s to %s', (input, expected) => {
    expect(toLocalWslDropPath(input, { distro: 'Ubuntu' })).toBe(expected)
  })

  it.each([
    ['\\\\wsl.localhost\\Debian\\home\\me\\a.txt', 'Ubuntu'],
    ['\\\\wsl$\\Ubuntu\\home\\me\\a.txt', null]
  ])('leaves %s unchanged for target distro %s', (input, distro) => {
    expect(toLocalWslDropPath(input, { distro })).toBe(input)
  })

  it.each(['\\\\fileserver\\share\\doc.txt', '//fileserver/share/doc.txt', '\\\\?\\C:\\x\\y.txt'])(
    'leaves the non-WSL UNC path %s unchanged',
    (input) => {
      expect(toLocalWslDropPath(input, { distro: 'Ubuntu' })).toBe(input)
    }
  )
})
