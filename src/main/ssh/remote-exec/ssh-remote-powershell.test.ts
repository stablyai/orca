import { afterEach, describe, expect, it, vi } from 'vitest'

const OVERSIZED_SCRIPT = `Write-Output '${'orca '.repeat(1_000)}'`
const UTF8_OUTPUT_PREAMBLE =
  'try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch {}; '

function decodedScript(command: string): string {
  const encoded = /-EncodedCommand (\S+)$/.exec(command)?.[1] ?? ''
  return Buffer.from(encoded, 'base64').toString('utf16le')
}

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

    expect(powerShellCommand('exit 0')).toMatch(
      /^powershell\.exe -NoProfile -NonInteractive -EncodedCommand [A-Za-z0-9+/=]+$/
    )
    expect(() => powerShellCommand(OVERSIZED_SCRIPT)).toThrow(
      'the compression fallback did not load'
    )
    expect(warn).toHaveBeenCalledOnce()
  })

  it('pins UTF-8 stdout on inline and compressed commands', async () => {
    const { powerShellCommand } = await import('./ssh-remote-powershell')
    await vi.dynamicImportSettled()

    expect(decodedScript(powerShellCommand('exit 0'))).toBe(`${UTF8_OUTPUT_PREAMBLE}exit 0`)
    expect(
      decodedScript(powerShellCommand(OVERSIZED_SCRIPT)).startsWith(UTF8_OUTPUT_PREAMBLE)
    ).toBe(true)
  })
})
