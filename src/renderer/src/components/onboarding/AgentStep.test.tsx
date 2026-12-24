// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentStep } from './AgentStep'

afterEach(() => {
  cleanup()
})

describe('AgentStep', () => {
  it('keeps other non-featured installed agents visible when one is selected', () => {
    render(
      <AgentStep
        agentSurface="terminal"
        selectedAgent="gemini"
        onSelect={vi.fn()}
        detectedSet={new Set(['gemini', 'aider', 'goose'])}
        isDetecting={false}
      />
    )

    expect(screen.getByRole('button', { name: /Gemini/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Aider/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Goose/i })).toBeTruthy()
  })

  it('orders chat-capable installed agents ahead of terminal-only agents in chat mode', () => {
    render(
      <AgentStep
        agentSurface="chat"
        selectedAgent="pi"
        onSelect={vi.fn()}
        detectedSet={new Set(['claude', 'pi'])}
        isDetecting={false}
        chatAgents={['claude', 'pi']}
        chatDetected={['pi']}
      />
    )

    const buttons = screen
      .getAllByRole('button')
      .map((btn) => btn.textContent ?? '')
      .filter((text) => text.includes('Claude') || text.includes('Pi'))
    expect(buttons[0]).toContain('Pi')
    expect(buttons[1]).toContain('Claude')
  })

  it('keeps an installed agent in place and retains the Not installed header when picked inside the expanded disclosure', () => {
    const onSelect = vi.fn()
    const detectedSet = new Set<'claude' | 'aider'>(['claude', 'aider'])
    const { rerender } = render(
      <AgentStep
        agentSurface="terminal"
        selectedAgent="claude"
        onSelect={onSelect}
        detectedSet={detectedSet}
        isDetecting={false}
      />
    )

    // Header count matches rendered featured tiles (1), not double-counting hidden installed agents.
    expect(screen.getByText('Detected on your system').parentElement?.textContent).toContain('1')

    fireEvent.click(screen.getByRole('button', { name: /Show .* more agent/i }))
    const aiderButton = screen.getByRole('button', { name: /Aider/i })
    fireEvent.click(aiderButton)
    expect(onSelect).toHaveBeenCalledWith('aider', true)

    rerender(
      <AgentStep
        agentSurface="terminal"
        selectedAgent="aider"
        onSelect={onSelect}
        detectedSet={detectedSet}
        isDetecting={false}
      />
    )
    // Same DOM button remains mounted in place (no teleportation / focus drop) and Not installed header stays visible.
    expect(screen.getByRole('button', { name: /Aider/i })).toBe(aiderButton)
    expect(screen.getByText('Not installed')).toBeTruthy()
  })

  it('always surfaces installed chat-capable agents in chat mode even when a featured terminal agent is installed', () => {
    render(
      <AgentStep
        agentSurface="chat"
        selectedAgent="codex"
        onSelect={vi.fn()}
        detectedSet={new Set(['codex', 'opencode'])}
        isDetecting={false}
        chatAgents={['codex', 'opencode']}
        chatDetected={['opencode']}
      />
    )

    expect(screen.getByRole('button', { name: /OpenCode/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Codex/i })).toBeTruthy()
  })

  it('labels uninstalled terminal-only agents as Opens in a terminal in chat mode', () => {
    render(
      <AgentStep
        agentSurface="chat"
        selectedAgent="claude"
        onSelect={vi.fn()}
        detectedSet={new Set(['claude'])}
        isDetecting={false}
        chatAgents={['claude']}
        chatDetected={['claude']}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: /Show .* more agent/i }))
    expect(screen.getByText('Not installed')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Aider/i }).textContent).toContain(
      'Opens in a terminal'
    )
  })
})
