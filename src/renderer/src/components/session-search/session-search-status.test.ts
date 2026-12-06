import { describe, expect, it } from 'vitest'
import type { AiVaultSearchStatus } from '../../../../shared/ai-vault/search/ai-vault-search-types'
import { createOrcaI18n } from '../../../../shared/i18n/orca-i18n-instance'
import { sessionSearchStatusDetails } from './session-search-status'

function degradedStatus(filesFailed: number, degradedRootCount: number): AiVaultSearchStatus {
  return {
    enabled: true,
    phase: 'degraded',
    filesIndexed: 12,
    filesDue: 0,
    filesFailed,
    degradedRoots: Array.from({ length: degradedRootCount }, () => ({ reason: 'unreadable' })),
    lastReconcileAt: null,
    lastSweepCompletedAt: null,
    generation: 1
  }
}

describe('sessionSearchStatusDetails', () => {
  it('uses the singular for one unreadable session and one unchecked folder', () => {
    expect(sessionSearchStatusDetails(degradedStatus(1, 1))).toEqual([
      '1 session could not be read and will be retried.',
      '1 session folder could not be checked.'
    ])
  })

  it('keeps the plural for other counts', () => {
    expect(sessionSearchStatusDetails(degradedStatus(3, 2))).toEqual([
      '3 sessions could not be read and will be retried.',
      '2 session folders could not be checked.'
    ])
  })

  it('still fills a translated pack that predates the count placeholder', async () => {
    const { i18n, translate } = createOrcaI18n({
      loadCatalog: () => undefined,
      englishResources: {}
    })
    i18n.addResourceBundle('nl', 'translation', {
      sessionHistory: {
        status: { unreadable: '{{failed}} sessies NL', roots: '{{roots}} mappen NL' }
      }
    })
    await i18n.changeLanguage('nl')
    expect(sessionSearchStatusDetails(degradedStatus(3, 2), translate)).toEqual([
      '3 sessies NL',
      '2 mappen NL'
    ])
  })
})
