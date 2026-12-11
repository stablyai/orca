import { describe, expect, it } from 'vitest'
import { powerShellCommand } from './ssh-remote-powershell'

describe('powerShellCommand', () => {
  it('pins UTF-8 stdout', () => {
    const encoded = /-EncodedCommand (\S+)$/.exec(powerShellCommand('exit 0'))?.[1] ?? ''
    expect(Buffer.from(encoded, 'base64').toString('utf16le')).toBe(
      'try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch {}; exit 0'
    )
  })
})
