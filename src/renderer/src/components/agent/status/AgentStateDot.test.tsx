// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { i18n } from '@/i18n/i18n'
import { TranslationScopeProvider } from '@/i18n/translation-scope-provider'
import { AgentStateDot, type AgentDotState } from './AgentStateDot'

// React Compiler caches each label on its inputs, so the dot's words must come through
// useTranslate(); each case keeps one mount across the language switch. A sentinel catalog
// stands in for the real one, so only the switch is under test, not its copy.

// Expose the label the dot hands its tooltip, without hovering through Radix's open delay.
vi.mock('@/components/agent/status/StateIndicatorTooltip', () => ({
  StateIndicatorTooltip: ({
    label,
    children
  }: {
    label: string | null
    children: React.ReactNode
  }): React.JSX.Element => (
    <span data-testid="tooltip" data-label={label ?? ''}>
      {children}
    </span>
  )
}))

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
      },
      workspace: { activity: { unreadLabel: 'switched unread {{status}}' } }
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

function renderInScope(node: React.ReactNode): void {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  render(<TranslationScopeProvider>{node}</TranslationScopeProvider>)
}

async function switchToZh(): Promise<void> {
  await act(async () => {
    await i18n.changeLanguage('zh')
  })
}

function tooltipLabel(): string | null {
  return screen.getByTestId('tooltip').getAttribute('data-label')
}

describe('AgentStateDot after a language switch, without remounting', () => {
  it.each<[AgentDotState, string]>([
    ['working', 'Working'],
    ['monitoring', 'Monitoring background tasks'],
    ['waiting', 'Waiting for input'],
    ['unverifiable', 'No recent update'],
    ['failed', 'Failed'],
    ['done', 'Done']
  ])('re-labels the %s glyph and its default tooltip', async (state, en) => {
    renderInScope(<AgentStateDot state={state} />)
    expect(screen.getByLabelText(en)).toBeTruthy()
    expect(tooltipLabel()).toBe(en)

    await switchToZh()

    expect(screen.getByLabelText(`switched ${state}`)).toBeTruthy()
    expect(screen.queryByLabelText(en)).toBeNull()
    expect(tooltipLabel()).toBe(`switched ${state}`)
  })

  it('re-labels the progress ring with its percentage', async () => {
    renderInScope(<AgentStateDot state="working" progress={40} />)
    expect(screen.getByLabelText('Working · 40%')).toBeTruthy()
    expect(tooltipLabel()).toBe('Working · 40%')

    await switchToZh()

    expect(screen.getByLabelText('switched working · 40%')).toBeTruthy()
    expect(tooltipLabel()).toBe('switched working · 40%')
  })

  it('re-labels an unread completion', async () => {
    renderInScope(<AgentStateDot state="done" unread />)
    expect(screen.getByLabelText('Done · Unread')).toBeTruthy()
    expect(tooltipLabel()).toBe('Done · Unread')

    await switchToZh()

    expect(screen.getByLabelText('switched unread switched done')).toBeTruthy()
    expect(tooltipLabel()).toBe('switched unread switched done')
  })
})
