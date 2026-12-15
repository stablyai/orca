import { afterEach, describe, expect, it, vi } from 'vitest'
import { windowsComSpec } from './windows-system-binary'

describe('windowsComSpec', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('honors a drive-rooted ComSpec without warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(windowsComSpec({ ComSpec: 'D:\\Tools\\cmd.exe', SystemRoot: 'C:\\Windows' })).toBe(
      'D:\\Tools\\cmd.exe'
    )
    expect(warn).not.toHaveBeenCalled()
  })

  it('warns once and falls back for a non-drive-rooted ComSpec', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const unc = { ComSpec: '\\\\server\\share\\cmd.exe', SystemRoot: 'C:\\Windows' }
    expect(windowsComSpec(unc)).toBe('C:\\Windows\\System32\\cmd.exe')
    expect(windowsComSpec(unc)).toBe('C:\\Windows\\System32\\cmd.exe')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/ComSpec.*not drive-rooted/)
  })

  it('falls back silently when ComSpec is missing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(windowsComSpec({ SystemRoot: 'C:\\Windows' })).toBe('C:\\Windows\\System32\\cmd.exe')
    expect(warn).not.toHaveBeenCalled()
  })
})
