// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { i18n, setRendererUiLanguage } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { accountsSection } from '../../../status-bar/usage/DeepSeekBalance.fixture'
import { SettingsSearchScope } from '../../section-layout/settings-section-search-context'
import * as search from '../accounts-deepseek-search'
import { DeepSeekAccountsSection } from './DeepSeekAccountsSection'
import { LOCAL_USAGE_CREDENTIAL_HOST } from './usage-credential-host'

vi.mock('./use-deepseek-credentials', () => ({
  useDeepSeekCredentials: () => ({
    access: 'ready',
    apiKeyDraft: '',
    saved: {}
  })
}))

const originalLanguage = i18n.language
const originalQuery = useAppStore.getState().settingsSearchQuery

afterEach(async () => {
  cleanup()
  useAppStore.setState({ settingsSearchQuery: originalQuery })
  await i18n.changeLanguage(originalLanguage)
})

function renderSearch(query: string, section: React.ReactNode): void {
  useAppStore.setState({ settingsSearchQuery: query })
  render(
    <SettingsSearchScope
      entries={search.getAccountsDeepSeekSearchEntries()}
      childEntries={[search.getAccountsDeepSeekBalanceRowSearchEntry()]}
    >
      {section}
    </SettingsSearchScope>
  )
}

it.each(['DeepSeek balance', 'prepaid balance', 'account balance', '账户余额', '预付余额'])(
  'shows the Chinese balance details for %s',
  async (query) => {
    await setRendererUiLanguage('zh')
    renderSearch(query, accountsSection.render())
    expect(screen.queryByText(/14[.,]5/)).not.toBeNull()
  }
)

it.each(['zh', 'en'] as const)('preserves prepaid key visibility in %s', async (locale) => {
  await setRendererUiLanguage(locale)
  const empty = (
    <DeepSeekAccountsSection
      host={LOCAL_USAGE_CREDENTIAL_HOST}
      hostNamed={false}
      deepseekRateLimits={null}
    />
  )
  for (const section of [empty, accountsSection.render()]) {
    renderSearch('prepaid', section)
    expect(Boolean(document.getElementById('deepseek-api-key'))).toBe(locale === 'zh')
    expect(Boolean(screen.queryByText(/14[.,]5/))).toBe(section !== empty)
    cleanup()
  }
})
