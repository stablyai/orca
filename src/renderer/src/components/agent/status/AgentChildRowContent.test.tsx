// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { i18n } from '@/i18n/i18n'
import { TranslationScopeProvider } from '@/i18n/translation-scope-provider'
import type { AgentChildRowModel } from '../../../../../shared/agent-status/presentation/agent-child-row-model'
import { AgentChildRowContent } from './AgentChildRowContent'

// A settled row's props never change (its clock is frozen), so the memoized row must take its
// words from useTranslate() to follow a language switch. A sentinel catalog isolates the switch.

beforeAll(() => {
  i18n.addResourceBundle(
    'zh',
    'translation',
    {
      auto: { components: { AgentStateDot: { done: 'switched done' } } },
      components: { agentChildRow: { ended: 'switched ended' } }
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

it('a settled row follows a language switch without remounting', async () => {
  const row: AgentChildRowModel = {
    id: 'child-1',
    kind: 'agent',
    displayState: 'done',
    name: '',
    detail: { kind: 'ended' },
    firstObservedAt: 0,
    recencyAt: 0,
    settledAt: 0,
    canStop: false,
    settled: true,
    owned: []
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const { container } = render(
    <TranslationScopeProvider>
      <AgentChildRowContent
        row={row}
        now={1_000}
        leadClassName="lead"
        trailClassName="trail"
        separator=" · "
        dotTitle={null}
      />
    </TranslationScopeProvider>
  )
  const line = (): string =>
    `${container.querySelector('.lead')?.textContent}|${container.querySelector('.trail')?.textContent}`
  expect(line()).toBe('Done| · Ended')

  await act(async () => {
    await i18n.changeLanguage('zh')
  })

  expect(line()).toBe('switched done| · switched ended')
})
