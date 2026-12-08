import { afterEach, describe, expect, it, vi } from 'vitest'
import { toLocalWslDropPath } from './terminal-drop-local-wsl'

describe('toLocalWslDropPath', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    ['C:\\Users\\me\\My Docs\\a b.txt', '/mnt/c/Users/me/My Docs/a b.txt'],
    ['D:\\', '/mnt/d/'],
    ['C:/x/y.txt', '/mnt/c/x/y.txt'],
    ['C:\\x\\a\uF05Cb.txt', '/mnt/c/x/a\\b.txt'],
    ['\\\\wsl$\\Ubuntu\\home\\me\\a.txt', '/home/me/a.txt'],
    ['\\\\wsl.localhost\\Ubuntu\\home\\me\\a.txt', '/home/me/a.txt'],
    ['/home/me/a.txt', '/home/me/a.txt']
  ])('maps %s to %s', (input, expected) => {
    expect(toLocalWslDropPath(input)).toBe(expected)
  })

  it.each(['\\\\fileserver\\share\\doc.txt', '//fileserver/share/doc.txt', '\\\\?\\C:\\x\\y.txt'])(
    'leaves the non-WSL UNC path %s unchanged',
    (input) => {
      expect(toLocalWslDropPath(input)).toBe(input)
    }
  )

  it('maps a drive path where the sandboxed renderer has no process global', () => {
    vi.stubGlobal('process', undefined)
    expect(toLocalWslDropPath('C:\\x\\a\uF05Cb.txt')).toBe('/mnt/c/x/a\\b.txt')
  })
})
