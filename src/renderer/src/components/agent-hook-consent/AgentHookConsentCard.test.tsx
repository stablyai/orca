// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { AgentHookTarget } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { formatAgentProductName } from '../../../../shared/agent-status/presentation/agent-type-label'
import { AgentHookConsentOfferCard } from './AgentHookConsentCard'

function setWindowProp(key: string, value: unknown): void {
  Object.defineProperty(window, key, {
    configurable: true,
    writable: true,
    value
  })
}

describe('AgentHookConsentOfferCard', () => {
  const originalMatchMedia = window.matchMedia
  const originalApi = Object.getOwnPropertyDescriptor(window, 'api')

  beforeEach(() => {
    setWindowProp(
      'matchMedia',
      vi.fn().mockReturnValue({
        matches: true,
        media: '(prefers-reduced-motion: reduce)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      })
    )
  })

  afterEach(() => {
    cleanup()
    setWindowProp('matchMedia', originalMatchMedia)
    if (originalApi) {
      Object.defineProperty(window, 'api', originalApi)
    } else {
      Reflect.deleteProperty(window, 'api')
    }
  })

  it('renders focusable accessible icons matching Install for all and non-clipping slide headings', async () => {
    const coveredAgents: AgentHookTarget[] = [
      'claude',
      'codex',
      'antigravity',
      'cursor',
      'grok',
      'copilot'
    ]
    const installedBatches: AgentHookTarget[][] = []
    const decide = vi.fn(({ agents }: { agents: AgentHookTarget[] }) => {
      installedBatches.push(agents)
      return Promise.resolve(
        agents.map((agent) => ({
          agent,
          state: 'installed',
          configPath: `/tmp/${agent}.json`,
          managedHooksPresent: true,
          detail: null
        }))
      )
    })
    setWindowProp('api', { agentHookConsent: { decide } })

    render(
      <AgentHookConsentOfferCard
        offer={{
          agent: 'claude',
          agents: coveredAgents,
          configPath: '/tmp/claude.json'
        }}
      />
    )

    const checkbox = screen.getByRole('checkbox', { name: 'Install for all my agents' })
    const expectedLabels = coveredAgents.map((agent) => formatAgentProductName(agent))
    const descriptionId = checkbox.getAttribute('aria-describedby')
    expect(descriptionId).toBeTruthy()
    const descriptionEl = descriptionId ? document.getElementById(descriptionId) : null
    expect(descriptionEl?.textContent).toBe(expectedLabels.join(', '))

    const toggle = screen.getByRole('button', { name: 'Show which agents' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent?.trim()).toBe('')
    expect(screen.queryByRole('list', { name: 'Show which agents' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Later' })).toBeNull()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(checkbox.getAttribute('aria-checked')).toBe('true')

    const list = screen.getByRole('list', { name: 'Show which agents' })
    const renderedLabels = Array.from(list.querySelectorAll('[role="listitem"]')).map(
      (el) => el.textContent?.trim() ?? ''
    )
    expect(renderedLabels).toEqual(expectedLabels)

    const subagentsHeading = screen.getByText('Richer subagent information')
    const slideInner = subagentsHeading.parentElement
    const slideWrapper = slideInner?.parentElement
    expect(slideInner?.className).toContain('justify-start')
    expect(slideWrapper?.className).toContain('min-h-[200px]')
    expect(slideWrapper?.className).not.toContain(' h-[200px]')

    fireEvent.click(screen.getByRole('button', { name: 'Install' }))

    await waitFor(() => {
      expect(decide).toHaveBeenCalledTimes(1)
    })
    expect(installedBatches[0]).toEqual(coveredAgents)
    expect(installedBatches[0]?.map((agent) => formatAgentProductName(agent))).toEqual(
      renderedLabels
    )
  })
})
