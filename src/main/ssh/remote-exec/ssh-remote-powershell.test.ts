import { afterEach, describe, expect, it, vi } from 'vitest'

const OVERSIZED_SCRIPT = `Write-Output '${'orca '.repeat(1_000)}'`

describe('powerShellCommand', () => {
  afterEach(() => {
    vi.doUnmock('./ssh-remote-powershell-self-extracting-script')
    vi.resetModules()
    vi.restoreAllMocks()
  })

  it('loads and sends inline commands when antivirus removed the self-extracting bootstrap', async () => {
    vi.doMock('./ssh-remote-powershell-self-extracting-script', () => {
      throw new Error('ENOENT: no such file or directory')
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { powerShellCommand } = await import('./ssh-remote-powershell')
    await vi.dynamicImportSettled()

    expect(powerShellCommand('exit 0')).toBe(
      'powershell.exe -NoProfile -NonInteractive -EncodedCommand ZQB4AGkAdAAgADAA'
    )
    expect(() => powerShellCommand(OVERSIZED_SCRIPT)).toThrow(
      'the compression fallback did not load'
    )
    expect(warn).toHaveBeenCalledOnce()
  })
})
