import { describe, expect, it } from 'vitest'
import { normalizeWslColdRestoreCwd } from './wsl-cold-restore-cwd'

const wslHistoryCwd = '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\repo'

describe('normalizeWslColdRestoreCwd after a project runtime flip', () => {
  it('reopens a Windows-host pane at its requested folder, not WSL history that would pick wsl.exe', () => {
    expect(
      normalizeWslColdRestoreCwd({
        recoveredCwd: wslHistoryCwd,
        requestedCwd: 'C:\\repo',
        platform: 'win32'
      })
    ).toBe('C:\\repo')
  })

  it('keeps a Windows-host pane in its own recovered Windows folder', () => {
    expect(
      normalizeWslColdRestoreCwd({
        recoveredCwd: 'C:\\repo\\src',
        requestedCwd: 'C:\\repo',
        platform: 'win32'
      })
    ).toBe('C:\\repo\\src')
  })

  it('keeps a WSL pane in its recovered distro folder', () => {
    expect(
      normalizeWslColdRestoreCwd({
        recoveredCwd: wslHistoryCwd,
        requestedCwd: 'C:\\repo',
        wslDistro: 'Ubuntu',
        platform: 'win32'
      })
    ).toBe(wslHistoryCwd)
  })

  it('leaves recovered folders alone off Windows', () => {
    expect(
      normalizeWslColdRestoreCwd({
        recoveredCwd: '//wsl.localhost/Ubuntu/home/me',
        requestedCwd: '/home/me',
        platform: 'linux'
      })
    ).toBe('//wsl.localhost/Ubuntu/home/me')
  })
})
