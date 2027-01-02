import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type ExecCallback = (error: Error | null, stdout: string) => void

const execFileMock =
  vi.fn<(file: string, args: readonly string[], options: object, callback: ExecCallback) => void>()

vi.mock('node:child_process', () => ({
  execFile: (...args: Parameters<typeof execFileMock>) => execFileMock(...args)
}))

const MAGIC_DNS_SCUTIL = `DNS configuration
resolver #1
  nameserver[0] : 100.100.100.100
DNS configuration (for scoped queries)
resolver #1
  nameserver[0] : 192.168.1.1
`

describe('withMacTailscaleDnsHint', () => {
  const originalPlatform = process.platform

  beforeEach(() => {
    vi.resetModules()
    execFileMock.mockReset()
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  })

  it('awaits async execFile on cold cache, deduplicates concurrent probes, and caches within TTL', async () => {
    let resolveProbe: ExecCallback = () => {}
    execFileMock.mockImplementation((_file, _args, _options, callback) => {
      resolveProbe = callback
    })

    const { withMacTailscaleDnsHint } = await import('./macos-tailscale-dns-diagnostic')

    const first = withMacTailscaleDnsHint('Request failed: ENOTFOUND api.example.com')
    const second = withMacTailscaleDnsHint('Connection refused: getaddrinfo failed')
    expect(execFileMock).toHaveBeenCalledTimes(1)
    expect(execFileMock).toHaveBeenCalledWith(
      '/usr/sbin/scutil',
      ['--dns'],
      { encoding: 'utf8', timeout: 1500 },
      expect.any(Function)
    )

    resolveProbe(null, MAGIC_DNS_SCUTIL)
    const [firstMessage, secondMessage] = await Promise.all([first, second])
    expect(firstMessage).toContain('Tailscale MagicDNS (100.100.100.100)')
    expect(secondMessage).toContain('Tailscale MagicDNS (100.100.100.100)')

    const third = await withMacTailscaleDnsHint('Another ENOTFOUND error')
    expect(third).toContain('Tailscale MagicDNS (100.100.100.100)')
    expect(execFileMock).toHaveBeenCalledTimes(1)
  })

  it('skips probing for non-DNS errors', async () => {
    const { withMacTailscaleDnsHint } = await import('./macos-tailscale-dns-diagnostic')

    const message = await withMacTailscaleDnsHint('SyntaxError: unexpected token')
    expect(message).toBe('SyntaxError: unexpected token')
    expect(execFileMock).not.toHaveBeenCalled()
  })

  it('returns the original message unchanged when execFile fails', async () => {
    execFileMock.mockImplementation((_file, _args, _options, callback) => {
      callback(new Error('scutil failed'), '')
    })

    const { withMacTailscaleDnsHint } = await import('./macos-tailscale-dns-diagnostic')

    const message = await withMacTailscaleDnsHint('Request failed: ENOTFOUND api.example.com')
    expect(message).toBe('Request failed: ENOTFOUND api.example.com')
    expect(execFileMock).toHaveBeenCalledTimes(1)
  })
})
