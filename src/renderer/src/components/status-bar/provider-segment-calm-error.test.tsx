import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

vi.mock('@/i18n/i18n', () => ({
  i18n: { language: 'en' },
  translate: (_key: string, fallback: string, values?: Record<string, string>) => {
    let result = fallback
    for (const [key, value] of Object.entries(values ?? {})) {
      result = result.replace(`{{${key}}}`, value)
    }
    return result
  }
}))

vi.mock('@/components/agent/icons/AgentIcon', () => ({
  AgentIcon: () => null
}))

vi.mock('../../store', () => ({
  useAppStore: (selector: (state: { usagePercentageDisplay: 'used' | 'remaining' }) => unknown) =>
    selector({ usagePercentageDisplay: 'used' })
}))

// "Not configured on Orca Cloud" sat in every cloud workspace's status bar for good; it is a quiet "--"
// with the reason on hover. (Real read failures follow upstream's chip alert since the 12-07 sync.)
describe('ProviderSegment calm error', () => {
  it('owner not set up (e.g. "Not configured on Orca Cloud") is the same quiet "--"', async () => {
    const { ProviderSegment } = await import('./usage/StatusBarProviderSegment')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal placeholder fixture.
    const p = {
      provider: 'codex',
      session: null,
      weekly: null,
      updatedAt: 0,
      error: 'Not configured on Orca Cloud',
      status: 'error',
      usageMetadata: {
        ownerNotSetUp: {
          kind: 'not-configured',
          ownerLabel: 'Orca Cloud',
          signInSavedHereOnly: false
        }
      }
    } as unknown as ProviderRateLimits
    const html = renderToStaticMarkup(
      <ProviderSegment p={p} compact={false} display="used" mode="verbose" />
    )
    expect(html).toContain('--')
    // The reason stays on hover (upstream words it "Not configured"); nothing shows inline.
    expect(html).toContain('title="Codex: Not configured"')
    expect(html).not.toContain('>Not configured')
  })
})
