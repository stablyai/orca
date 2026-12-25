import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveDefaultHermesHome } from './hermes-default-home'

describe('resolveDefaultHermesHome', () => {
  it('reads a Windows env whose LOCALAPPDATA key keeps its saved spelling', () => {
    const localAppData = resolve('/', 'AppData', 'Local')
    expect(
      resolveDefaultHermesHome({
        homeDir: join('/', 'user-home'),
        env: { LocalAppData: localAppData },
        platform: 'win32',
        directoryExists: () => false
      })
    ).toBe(join(localAppData, 'hermes'))
  })
})
