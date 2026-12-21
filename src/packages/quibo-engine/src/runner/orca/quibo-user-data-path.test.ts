import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { defaultQuiboUserDataPath } from './orca-cli'

describe('defaultQuiboUserDataPath', () => {
  const appData = join('/Users/u', 'Library', 'Application Support')
  const quibo = join(appData, 'Quibo')
  const orca = join(appData, 'orca')
  const resolve = (...present: string[]) =>
    defaultQuiboUserDataPath('darwin', '/Users/u', undefined, undefined, (path) =>
      present.includes(path)
    )

  it('prefers the Quibo folder and falls back to legacy orca only until Quibo exists', () => {
    expect(resolve(quibo, orca)).toBe(quibo)
    expect(resolve(orca)).toBe(orca)
    expect(resolve()).toBe(quibo)
  })

  it('uses APPDATA on Windows and XDG config on Linux', () => {
    const none = () => false
    expect(defaultQuiboUserDataPath('win32', '/h', '/roaming', undefined, none)).toBe(
      join('/roaming', 'Quibo')
    )
    expect(defaultQuiboUserDataPath('linux', '/h', undefined, '/xdg', none)).toBe(
      join('/xdg', 'Quibo')
    )
  })
})
