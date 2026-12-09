import { beforeEach, describe, expect, it, vi } from 'vitest'

const execFileMock = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ execFile: execFileMock, execFileSync: vi.fn() }))

import {
  isMacTailscaleDnsHintCandidate,
  parseMacTailscaleDnsDiagnostic,
  refreshMacTailscaleDnsDiagnosticForTests,
  resetMacTailscaleDnsDiagnosticForTests,
  withMacTailscaleDnsHint,
  withMacTailscaleDnsHintForDiagnostic
} from './macos-tailscale-dns-diagnostic'

const MAGIC_DNS_HINT_SUFFIX =
  'macOS is using Tailscale MagicDNS (100.100.100.100) as the only global DNS resolver; add an upstream DNS server to the active network service or configure Tailscale global nameservers, then retry.'

const TAILSCALE_ONLY_OUTPUT = `DNS configuration

resolver #1
  nameserver[0] : 100.100.100.100
  flags    : Request A records

DNS configuration (for scoped queries)

resolver #1
  nameserver[0] : 192.168.1.1
`

const UPSTREAM_OUTPUT = `DNS configuration

resolver #1
  nameserver[0] : 1.1.1.1
  nameserver[1] : 100.100.100.100
`

/** Runs the execFile callback with the given scutil result. */
function stubScutil(result: { error?: Error | null; stdout?: string }): void {
  execFileMock.mockImplementation((_file, _args, _opts, callback) => {
    callback(result.error ?? null, result.stdout ?? '')
    return {}
  })
}

function setPlatform(platform: NodeJS.Platform): () => void {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: platform })
  return () => {
    if (original) {
      Object.defineProperty(process, 'platform', original)
    }
  }
}

describe('parseMacTailscaleDnsDiagnostic', () => {
  it('returns the Tailscale magic DNS nameserver when it is the only global resolver', () => {
    expect(parseMacTailscaleDnsDiagnostic(TAILSCALE_ONLY_OUTPUT)).toEqual({
      globalNameservers: ['100.100.100.100']
    })
  })

  it('ignores scoped nameservers when reading the global section', () => {
    expect(parseMacTailscaleDnsDiagnostic(TAILSCALE_ONLY_OUTPUT)?.globalNameservers).toEqual([
      '100.100.100.100'
    ])
  })

  it('returns null when an upstream resolver is also configured', () => {
    expect(parseMacTailscaleDnsDiagnostic(UPSTREAM_OUTPUT)).toBeNull()
  })

  it('returns null when no nameserver is listed', () => {
    expect(parseMacTailscaleDnsDiagnostic('DNS configuration\n')).toBeNull()
  })
})

describe('isMacTailscaleDnsHintCandidate', () => {
  it('accepts lookup failure codes in the message', () => {
    expect(isMacTailscaleDnsHintCandidate('getaddrinfo ENOTFOUND api.example.com')).toBe(true)
  })

  it('accepts lookup failure text in the detail', () => {
    expect(isMacTailscaleDnsHintCandidate('request failed', 'could not resolve host')).toBe(true)
  })

  it('rejects unrelated errors', () => {
    expect(isMacTailscaleDnsHintCandidate('permission denied', 'exit 1')).toBe(false)
  })

  it('rejects a message that already carries the hint', () => {
    const hinted = `getaddrinfo ENOTFOUND host ${MAGIC_DNS_HINT_SUFFIX}`
    expect(isMacTailscaleDnsHintCandidate(hinted)).toBe(false)
  })
})

describe('withMacTailscaleDnsHintForDiagnostic', () => {
  it('appends the hint when a diagnostic is present and the error is a lookup failure', () => {
    const diagnostic = { globalNameservers: ['100.100.100.100'] }
    const result = withMacTailscaleDnsHintForDiagnostic('getaddrinfo ENOTFOUND x', null, diagnostic)
    expect(result).toBe(`getaddrinfo ENOTFOUND x ${MAGIC_DNS_HINT_SUFFIX}`)
  })

  it('returns the message unchanged when the diagnostic is null', () => {
    expect(withMacTailscaleDnsHintForDiagnostic('getaddrinfo ENOTFOUND x', null, null)).toBe(
      'getaddrinfo ENOTFOUND x'
    )
  })

  it('returns the message unchanged for non-lookup errors even with a diagnostic', () => {
    const diagnostic = { globalNameservers: ['100.100.100.100'] }
    expect(withMacTailscaleDnsHintForDiagnostic('disk full', null, diagnostic)).toBe('disk full')
  })
})

describe('withMacTailscaleDnsHint (async cache)', () => {
  let restorePlatform: () => void = () => {}

  beforeEach(() => {
    execFileMock.mockReset()
    resetMacTailscaleDnsDiagnosticForTests()
    restorePlatform = setPlatform('darwin')
  })

  it('returns the original message on a cold cache without blocking', () => {
    execFileMock.mockImplementation(() => ({}))
    const result = withMacTailscaleDnsHint('getaddrinfo ENOTFOUND x')
    expect(result).toBe('getaddrinfo ENOTFOUND x')
    expect(execFileMock).toHaveBeenCalledTimes(1)
    expect(execFileMock.mock.calls[0][0]).toBe('/usr/sbin/scutil')
    restorePlatform()
  })

  it('uses the async execFile API and never execFileSync', async () => {
    stubScutil({ stdout: TAILSCALE_ONLY_OUTPUT })
    await refreshMacTailscaleDnsDiagnosticForTests()
    expect(execFileMock).toHaveBeenCalledWith(
      '/usr/sbin/scutil',
      ['--dns'],
      expect.objectContaining({ timeout: 1500 }),
      expect.any(Function)
    )
    restorePlatform()
  })

  it('appends the hint once the background probe has cached a Tailscale-only resolver', async () => {
    stubScutil({ stdout: TAILSCALE_ONLY_OUTPUT })
    await refreshMacTailscaleDnsDiagnosticForTests()
    const result = withMacTailscaleDnsHint('getaddrinfo ENOTFOUND x')
    expect(result).toBe(`getaddrinfo ENOTFOUND x ${MAGIC_DNS_HINT_SUFFIX}`)
    restorePlatform()
  })

  it('does not start a second probe while the cache is fresh', async () => {
    stubScutil({ stdout: TAILSCALE_ONLY_OUTPUT })
    await refreshMacTailscaleDnsDiagnosticForTests()
    withMacTailscaleDnsHint('getaddrinfo ENOTFOUND x')
    withMacTailscaleDnsHint('getaddrinfo ENOTFOUND y')
    expect(execFileMock).toHaveBeenCalledTimes(1)
    restorePlatform()
  })

  it('deduplicates concurrent refreshes into one scutil run', async () => {
    stubScutil({ stdout: TAILSCALE_ONLY_OUTPUT })
    await Promise.all([
      refreshMacTailscaleDnsDiagnosticForTests(),
      refreshMacTailscaleDnsDiagnosticForTests(),
      refreshMacTailscaleDnsDiagnosticForTests()
    ])
    expect(execFileMock).toHaveBeenCalledTimes(1)
    restorePlatform()
  })

  it('caches null when scutil fails so a failing probe does not hint', async () => {
    stubScutil({ error: new Error('spawn failed') })
    await refreshMacTailscaleDnsDiagnosticForTests()
    expect(withMacTailscaleDnsHint('getaddrinfo ENOTFOUND x')).toBe('getaddrinfo ENOTFOUND x')
    restorePlatform()
  })

  it('does not hint when an upstream resolver is configured', async () => {
    stubScutil({ stdout: UPSTREAM_OUTPUT })
    await refreshMacTailscaleDnsDiagnosticForTests()
    expect(withMacTailscaleDnsHint('getaddrinfo ENOTFOUND x')).toBe('getaddrinfo ENOTFOUND x')
    restorePlatform()
  })

  it('returns the message unchanged and never probes on non-darwin platforms', () => {
    restorePlatform()
    const restoreLinux = setPlatform('linux')
    expect(withMacTailscaleDnsHint('getaddrinfo ENOTFOUND x')).toBe('getaddrinfo ENOTFOUND x')
    expect(execFileMock).not.toHaveBeenCalled()
    restoreLinux()
  })

  it('does not probe for messages that are not lookup failures', () => {
    withMacTailscaleDnsHint('permission denied')
    expect(execFileMock).not.toHaveBeenCalled()
    restorePlatform()
  })
})
