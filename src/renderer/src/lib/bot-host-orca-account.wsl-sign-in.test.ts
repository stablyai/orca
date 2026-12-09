import { describe, expect, it } from 'vitest'
import { validateManagedWslApprovalUrl } from './bot-host-orca-account-browser'

describe('validateManagedWslApprovalUrl', () => {
  it('accepts Orca Cloud approval pages and rejects non-Orca or spoofed URLs', () => {
    expect(validateManagedWslApprovalUrl('https://login.onorca.dev/device?code=ABCD-1234')).toEqual(
      { ok: true }
    )
    expect(validateManagedWslApprovalUrl('https://login.onorca.dev/approve')).toEqual({ ok: true })

    for (const hostileUrl of [
      'http://login.onorca.dev/device?code=ABCD-1234',
      'https://login.onorca.dev@evil.example/device',
      'https://login.onorca.dev.evil.example/device',
      'https://evil.example/https://login.onorca.dev/device',
      'javascript:alert(1)',
      'file:///C:/Windows/System32/calc.exe',
      ''
    ]) {
      const result = validateManagedWslApprovalUrl(hostileUrl)
      expect(result.ok, `expected ${hostileUrl} to be rejected`).toBe(false)
      if (!result.ok) {
        expect(result.error).toBeTruthy()
      }
    }
  })
})
