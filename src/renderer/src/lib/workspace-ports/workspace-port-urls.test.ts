import { describe, expect, it } from 'vitest'
import type { PortForwardEntry } from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { WorkspacePort } from '../../../../shared/workspace/ports/workspace-ports'
import { browserUrlForPortForwardEntry, forwardRowsForScan } from './workspace-port-urls'

const forward: PortForwardEntry = {
  id: 'forward',
  connectionId: 'wsl',
  localPort: 5174,
  remoteHost: 'localhost',
  remotePort: 5173
}

const listener: Extract<WorkspacePort, { kind: 'workspace' }> = {
  id: '127.0.0.1:5173:123',
  kind: 'workspace',
  owner: {
    worktreeId: 'workspace',
    repoId: 'repo',
    displayName: 'App',
    path: '/workspace',
    confidence: 'cwd'
  },
  port: 5173,
  bindHost: '127.0.0.1',
  connectHost: '127.0.0.1',
  protocol: 'https',
  advertisedUrl: 'https://app.localhost:5173'
}

describe('forwardRowsForScan', () => {
  it('uses the advertised scheme and hostname on the local tunnel port', () => {
    const [row] = forwardRowsForScan([forward], [listener])

    expect(row).toMatchObject({
      advertisedUrl: 'https://app.localhost:5173',
      advertisedProtocol: 'https'
    })
    expect(browserUrlForPortForwardEntry(row)).toBe('https://app.localhost:5174')
  })

  it('keeps HTTPS when the forwarded host falls back to IPv4', () => {
    const [row] = forwardRowsForScan(
      [{ ...forward, localPort: 3000, remotePort: 3000 }],
      [{ ...listener, port: 3000, advertisedUrl: 'https://localhost:3000' }]
    )

    expect(browserUrlForPortForwardEntry(row)).toBe('https://127.0.0.1:3000')
  })

  it('keeps the tunnel host when the banner names a non-local host', () => {
    const [row] = forwardRowsForScan(
      [forward],
      [{ ...listener, advertisedUrl: 'https://evil.example.com:5173' }]
    )

    // Why: only the scheme of a non-local banner may reach the opened URL.
    expect(browserUrlForPortForwardEntry(row)).toBe('https://127.0.0.1:5174')
  })

  it('leaves the forward alone when loopback listeners advertise different origins', () => {
    const conflictingListener = {
      ...listener,
      id: '::1:5173:456',
      bindHost: '::1',
      connectHost: '::1',
      advertisedUrl: 'https://other.localhost:5173'
    }
    const [row] = forwardRowsForScan([forward], [listener, conflictingListener])

    expect(row).toBe(forward)
  })

  it('leaves non-loopback forwards alone even when the scan has the same host and port', () => {
    const nonLoopbackForward = { ...forward, remoteHost: '192.168.1.2' }
    const [row] = forwardRowsForScan(
      [nonLoopbackForward],
      [{ ...listener, bindHost: '192.168.1.2', connectHost: '192.168.1.2' }]
    )

    expect(row).toBe(nonLoopbackForward)
  })

  it('preserves existing URL or protocol metadata', () => {
    const explicitUrl = { ...forward, advertisedUrl: 'http://existing.localhost:5173' }
    const explicitProtocol: PortForwardEntry = { ...forward, advertisedProtocol: 'http' }
    const [rowWithUrl, rowWithProtocol] = forwardRowsForScan(
      [explicitUrl, explicitProtocol],
      [listener]
    )

    expect(rowWithUrl).toBe(explicitUrl)
    expect(rowWithProtocol).toBe(explicitProtocol)
  })

  it('uses advertised HTTP on a port that normally implies HTTPS', () => {
    const [row] = forwardRowsForScan(
      [{ ...forward, localPort: 8443, remotePort: 8443 }],
      [{ ...listener, port: 8443, protocol: 'http', advertisedUrl: 'http://localhost:8443' }]
    )

    expect(browserUrlForPortForwardEntry(row)).toBe('http://127.0.0.1:8443')
  })
})
