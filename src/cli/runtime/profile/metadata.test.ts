import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getPlatformUserDataPath } from './metadata'

const appData = join('/home', 'u', 'Library', 'Application Support')
const quibo = join(appData, 'Quibo')
const orca = join(appData, 'orca')

describe('getPlatformUserDataPath', () => {
  it('prefers the Quibo folder and falls back to legacy orca only until Quibo exists', () => {
    const resolve = (...present: string[]) =>
      getPlatformUserDataPath('darwin', '/home/u', (path) => present.includes(path))
    expect(resolve(quibo, orca)).toBe(quibo)
    expect(resolve(orca)).toBe(orca)
    expect(resolve()).toBe(quibo)
  })

  it('names the Quibo folder under XDG config on Linux', () => {
    const previous = process.env.XDG_CONFIG_HOME
    delete process.env.XDG_CONFIG_HOME
    try {
      expect(getPlatformUserDataPath('linux', '/home/u', () => false)).toBe(
        join('/home/u', '.config', 'Quibo')
      )
    } finally {
      if (previous !== undefined) {
        process.env.XDG_CONFIG_HOME = previous
      }
    }
  })
})
