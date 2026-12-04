// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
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
    vi.restoreAllMocks()
    setWindowProp('matchMedia', originalMatchMedia)
    if (originalApi) {
      Object.defineProperty(window, 'api', originalApi)
    } else {
      Reflect.deleteProperty(window, 'api')
    }
  })

  it('explains where to remove hooks when Remove is available', async () => {
    render(
      <AgentHookConsentOfferCard
        offer={{ agent: 'claude', agents: ['claude'], configPath: '/tmp/claude.json' }}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'What hooks do' }))

    expect(
      await screen.findByText(
        'Where Remove is available, you can remove hooks anytime in Settings › Agents.'
      )
    ).toBeTruthy()
  })

  it('lists the exact agents installed by Install for all my agents', async () => {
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

    const toggle = screen.getByRole('button', { name: 'Install for all my agents' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('list', { name: 'Show which agents' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Later' })).toBeNull()

    // Toggling the checkbox must never expand or collapse the inline agent list.
    fireEvent.click(checkbox)
    expect(checkbox.getAttribute('aria-checked')).toBe('false')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('list', { name: 'Show which agents' })).toBeNull()

    fireEvent.click(checkbox)
    expect(checkbox.getAttribute('aria-checked')).toBe('true')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    toggle.focus()
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(toggle)
    expect(checkbox.getAttribute('aria-checked')).toBe('true')

    const list = screen.getByRole('list', { name: 'Show which agents' })
    expect(list.closest('[data-slot="collapsible-content"]')).not.toBeNull()
    expect(list.closest('[data-slot="popover-content"]')).toBeNull()
    const renderedLabels = Array.from(list.querySelectorAll('[role="listitem"]')).map(
      (el) => el.textContent?.trim() ?? ''
    )
    expect(renderedLabels).toEqual(expectedLabels)

    // Checkbox toggle while expanded must leave the section open.
    fireEvent.click(checkbox)
    expect(checkbox.getAttribute('aria-checked')).toBe('false')
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(checkbox)
    expect(checkbox.getAttribute('aria-checked')).toBe('true')

    // Collapsing hides the list and keeps focus on the trigger.
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(toggle)
    expect(screen.queryByRole('list', { name: 'Show which agents' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Install hooks' }))

    await waitFor(() => {
      expect(decide).toHaveBeenCalledTimes(1)
    })
    expect(installedBatches[0]).toEqual(coveredAgents)
    expect(installedBatches[0]?.map((agent) => formatAgentProductName(agent))).toEqual(
      renderedLabels
    )
  })

  it.each([
    {
      name: 'parse',
      failureKind: 'parse',
      rawDetail: 'Could not parse Claude settings.json',
      expectedReason: 'has a syntax error, so Orca left it untouched.',
      expectedAction: 'Fix the file, then try again.'
    },
    {
      name: 'write',
      failureKind: 'write',
      rawDetail: "EACCES: permission denied, open '/Users/demo/.claude/settings.json'",
      expectedReason: 'Orca can’t write to',
      expectedAction: 'Check the file’s permissions, then try again.'
    },
    {
      name: 'race',
      failureKind: 'race',
      rawDetail: '/Users/demo/.claude/settings.json changed while Orca was updating it',
      expectedReason: 'changed while Orca was updating it.',
      expectedAction: 'Try again.'
    },
    {
      name: 'other',
      failureKind: undefined,
      rawDetail: 'ENOSPC: no space left on device',
      expectedReason: 'Orca couldn’t update',
      expectedAction: 'Try again.'
    }
  ])(
    'renders Layout A error without raw detail for $name cause',
    async ({ failureKind, rawDetail, expectedReason, expectedAction }) => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
      const decide = vi.fn().mockResolvedValue([
        {
          agent: 'claude',
          state: 'error',
          configPath: '~/.claude/settings.json',
          managedHooksPresent: false,
          failureKind,
          detail: rawDetail
        }
      ])
      setWindowProp('api', { agentHookConsent: { decide } })

      render(
        <AgentHookConsentOfferCard
          offer={{
            agent: 'claude',
            agents: ['claude'],
            configPath: '~/.claude/settings.json'
          }}
        />
      )

      fireEvent.click(screen.getByRole('button', { name: 'Install hooks' }))

      await waitFor(() => {
        expect(screen.getByRole('status').textContent).toBe('Couldn’t add hooks to Claude Code')
      })
      const dialogText = screen.getByRole('dialog').textContent ?? ''
      expect(dialogText).toContain('~/.claude/settings.json')
      expect(dialogText).toContain(expectedReason)
      expect(dialogText).toContain(expectedAction)
      expect(dialogText).not.toContain('Couldn’t install hooks for')
      expect(dialogText).not.toContain('Could not parse')
      expect(dialogText).not.toContain('EACCES')
      expect(dialogText).not.toContain('ENOSPC')
      expect(dialogText).not.toContain('Nothing was changed')
      expect(screen.getByRole('button', { name: 'Don’t ask again' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
      expect(consoleError).toHaveBeenCalled()
    }
  )

  it('lists only failed agents in multi-agent failure and retries only those', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const batches: AgentHookTarget[][] = []
    const decide = vi.fn(({ agents }: { agents: AgentHookTarget[] }) => {
      batches.push(agents)
      if (batches.length === 1) {
        return Promise.resolve([
          {
            agent: 'claude',
            state: 'error',
            configPath: '~/.claude/settings.json',
            managedHooksPresent: false,
            failureKind: 'parse',
            detail: 'Could not parse Claude settings.json'
          },
          {
            agent: 'codex',
            state: 'installed',
            configPath: '~/.codex/hooks.json',
            managedHooksPresent: true,
            detail: null
          },
          {
            agent: 'cursor',
            state: 'error',
            configPath: '~/.cursor/hooks.json',
            managedHooksPresent: false,
            failureKind: 'write',
            detail: 'EACCES: permission denied'
          }
        ])
      }
      return Promise.resolve(
        agents.map((agent) => ({
          agent,
          state: 'installed',
          configPath: `~/.${agent}/hooks.json`,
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
          agents: ['claude', 'codex', 'cursor'],
          configPath: '~/.claude/settings.json'
        }}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Install hooks' }))

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe('Couldn’t add hooks to 2 agents')
    })
    expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      'Claude Code: Syntax error in ~/.claude/settings.json',
      'Cursor: Can’t write to ~/.cursor/hooks.json'
    ])

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    await waitFor(() => {
      expect(batches).toHaveLength(2)
    })
    expect(batches[1]).toEqual(['claude', 'cursor'])
    consoleError.mockRestore()
  })

  it('declines the failed agent and reports a failed cleanup without exposing diagnostics', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const errorToast = vi.spyOn(toast, 'error').mockImplementation(() => '')
    const cursorFailure = {
      agent: 'cursor',
      state: 'error',
      configPath: '~/.cursor/hooks.json',
      managedHooksPresent: true,
      failureKind: 'write',
      detail: 'EACCES: read-only hook config'
    }
    const decide = vi
      .fn()
      .mockResolvedValueOnce([
        {
          agent: 'claude',
          state: 'installed',
          configPath: '~/.claude/settings.json',
          detail: null
        },
        cursorFailure
      ])
      .mockResolvedValueOnce([cursorFailure])
    setWindowProp('api', { agentHookConsent: { decide } })

    render(
      <AgentHookConsentOfferCard
        offer={{
          agent: 'claude',
          agents: ['claude', 'cursor'],
          configPath: '~/.claude/settings.json'
        }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Install hooks' }))
    expect((await screen.findByRole('status')).textContent).toBe('Couldn’t add hooks to Cursor')
    fireEvent.click(screen.getByRole('button', { name: 'Don’t ask again' }))

    await waitFor(() =>
      expect(errorToast).toHaveBeenCalledWith('Couldn’t remove hooks for Cursor', {
        action: expect.any(Object)
      })
    )
    expect(decide).toHaveBeenLastCalledWith({ agents: ['cursor'], decision: 'declined' })
  })
})
