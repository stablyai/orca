// @vitest-environment happy-dom

import { act } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { i18n } from '@/i18n/i18n'
import { TranslationScopeProvider } from '@/i18n/translation-scope-provider'
import { GiteaIntegrationCard } from './token-source-control-integration-cards'

const mocks = vi.hoisted(() => ({ card: { tokenConfigured: false } }))

vi.mock('./source-control-preflight-card-status', () => ({
  usePreflightCardStatuses: () => ({
    statuses: {
      giteaStatus: 'not-configured',
      giteaAccount: null,
      giteaBaseUrl: null,
      giteaTokenConfigured: mocks.card.tokenConfigured
    },
    unavailable: false,
    host: null,
    refresh: () => {}
  })
}))

// Why: a sentinel catalog that puts the base URL before the token, which English never does.
beforeAll(() => {
  i18n.addResourceBundle(
    'zh',
    'translation',
    {
      settings: {
        integrations: {
          gitea: {
            tokenNeedsServerUrlMessage:
              'A <baseUrlEnv>{{baseUrlEnv}}</baseUrlEnv> B <tokenEnv>{{tokenEnv}}</tokenEnv> C',
            configureServerUrlMessage:
              'D <baseUrlEnv>{{baseUrlEnv}}</baseUrlEnv> E <tokenEnv>{{tokenEnv}}</tokenEnv> F'
          }
        }
      }
    },
    false,
    true
  )
})

afterAll(() => {
  i18n.removeResourceBundle('zh', 'translation')
})

afterEach(async () => {
  cleanup()
  await act(async () => {
    await i18n.changeLanguage('en')
  })
})

/** The env-var spans must sit directly in the instruction paragraph, with no wrapper. */
function readInstruction(): { text: string | null; envVars: (string | null)[] } {
  const spans = [...document.querySelectorAll('span.font-mono')]
  const paragraph = spans[0]?.parentElement
  expect(paragraph?.tagName).toBe('P')
  expect(paragraph?.getAttribute('class')).toBe('text-xs text-muted-foreground')
  for (const span of spans) {
    expect(span.parentElement).toBe(paragraph)
    expect(span.getAttribute('class')).toBe('font-mono text-[11px]')
  }
  return { text: paragraph?.textContent ?? null, envVars: spans.map((span) => span.textContent) }
}

it.each([
  {
    tokenConfigured: true,
    english:
      'ORCA_GITEA_TOKEN is set. Enter your Gitea server URL below (or set ORCA_GITEA_API_BASE_URL) so Orca only sends your token to your Gitea host.',
    translated: 'A ORCA_GITEA_API_BASE_URL B ORCA_GITEA_TOKEN C'
  },
  {
    tokenConfigured: false,
    english:
      'Public repositories are detected from their git remote. Set ORCA_GITEA_TOKEN and enter your Gitea server URL below (or set ORCA_GITEA_API_BASE_URL) for private repositories.',
    translated: 'D ORCA_GITEA_API_BASE_URL E ORCA_GITEA_TOKEN F'
  }
])(
  'keeps English intact and lets a translation reorder the styled env vars (token set: $tokenConfigured)',
  async ({ tokenConfigured, english, translated }) => {
    mocks.card.tokenConfigured = tokenConfigured
    render(
      <TranslationScopeProvider>
        <GiteaIntegrationCard />
      </TranslationScopeProvider>
    )
    expect(readInstruction()).toEqual({
      text: english,
      envVars: ['ORCA_GITEA_TOKEN', 'ORCA_GITEA_API_BASE_URL']
    })

    await act(async () => {
      await i18n.changeLanguage('zh')
    })
    expect(readInstruction()).toEqual({
      text: translated,
      envVars: ['ORCA_GITEA_API_BASE_URL', 'ORCA_GITEA_TOKEN']
    })
  }
)
