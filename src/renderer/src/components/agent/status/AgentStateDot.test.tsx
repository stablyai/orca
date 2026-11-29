// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { i18n } from '@/i18n/i18n'
import { TranslationScopeProvider } from '@/i18n/translation-scope-provider'
import { AgentStateDot, type AgentDotState } from './AgentStateDot'

// React Compiler caches each glyph's aria-label on its inputs, so the label must come through
// useTranslate(); each case keeps one mount across the language switch. A sentinel catalog
// stands in for the real one, so only the switch is under test, not its copy.

beforeAll(() => {
  i18n.addResourceBundle(
    'zh',
    'translation',
    {
      auto: {
        components: {
          AgentStateDot: {
            working: 'switched working',
            monitoring: 'switched monitoring',
            waiting: 'switched waiting',
            unverifiable: 'switched unverifiable',
            failed: 'switched failed',
            done: 'switched done'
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
  await i18n.changeLanguage('en')
  vi.unstubAllGlobals()
})

it.each<[AgentDotState, string]>([
  ['working', 'Working'],
  ['monitoring', 'Monitoring background tasks'],
  ['waiting', 'Waiting for input'],
  ['unverifiable', 'No recent update'],
  ['failed', 'Failed'],
  ['done', 'Done']
])('re-labels the %s glyph after a language switch without remounting', async (state, en) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  render(
    <TranslationScopeProvider>
      <AgentStateDot state={state} title={null} />
    </TranslationScopeProvider>
  )
  expect(screen.getByLabelText(en)).toBeTruthy()

  await act(async () => {
    await i18n.changeLanguage('zh')
  })

  expect(screen.getByLabelText(`switched ${state}`)).toBeTruthy()
  expect(screen.queryByLabelText(en)).toBeNull()
})
