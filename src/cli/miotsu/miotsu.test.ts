import { describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import type { MiotsuConnectionStatus } from '../../shared/miotsu/miotsu-credential-types'
import { MIOTSU_HANDLERS } from './miotsu'
import { formatMiotsuStatus, formatMiotsuStatusList } from './miotsu-format'

const STATUS: MiotsuConnectionStatus = {
  installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  apiOrigin: 'https://miotsu.example.test',
  account: 'work',
  application: { id: 'miotsu', name: 'Miotsu', version: '0.1.0' },
  apiBaseUrl: 'https://miotsu.example.test/api/integrations/saelix-connect/v1',
  webOrigin: 'https://miotsu.example.test',
  level: 4,
  scopes: ['project:read', 'issue:read'],
  expiresAt: '2026-09-01T00:00:00.000Z',
  connectedAt: '2026-06-01T12:00:00.000Z',
  lastVerifiedAt: '2026-06-01T12:00:00.000Z',
  credentialPresent: true
}

describe('Miotsu CLI status output', () => {
  it('prints the installation, origin, account, level, scopes and expiry', () => {
    const output = formatMiotsuStatus(STATUS)
    expect(output).toContain('Miotsu 0.1.0 — https://miotsu.example.test')
    expect(output).toContain('account: work')
    expect(output).toContain('installation: 3f2504e0-4f89-41d3-9a0c-0305e82c3301')
    expect(output).toContain('level: 4')
    expect(output).toContain('scopes: project:read, issue:read')
    expect(output).toContain('expires: 2026-09-01T00:00:00.000Z')
    expect(output).toContain('token: stored in the OS keychain')
  })

  it('prints a clear empty and keychain-unavailable result', () => {
    expect(formatMiotsuStatusList([], { kind: 'os-keychain' })).toBe('No saved Miotsu connections.')
    expect(
      formatMiotsuStatusList([], { kind: 'unavailable', reason: 'no OS keychain is available' })
    ).toBe('No saved Miotsu connections. no OS keychain is available')
  })

  it('runs the status command and never prints token material', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls `call`, which this fake implements with the success envelope.
    const client = {
      call: async () => ({
        id: '1',
        ok: true,
        result: {
          ok: true,
          connections: [STATUS],
          credentialProtection: { kind: 'os-keychain' }
        },
        _meta: { runtimeId: 'runtime' }
      })
    } as unknown as RuntimeClient

    await MIOTSU_HANDLERS['miotsu status']({
      flags: new Map(),
      client,
      cwd: '/',
      json: false
    })

    const output = String(log.mock.calls[0]?.[0] ?? '')
    expect(output).toContain('account: work')
    expect(output).not.toMatch(/sct_[0-9a-f]{16,}/)
    log.mockRestore()
  })
})
