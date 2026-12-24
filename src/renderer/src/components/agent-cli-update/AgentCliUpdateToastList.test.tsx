// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as httpLinkRouting from '@/lib/browser/navigation/http-link-routing'
import { agentCliReleaseNotesUrl } from '../../../../shared/agent-launch/installation/agent-cli-release-notes'
import { AgentCliUpdateToastList, type AgentCliUpdateToastItem } from './AgentCliUpdateToastList'

describe('AgentCliUpdateToastList', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('renders expanded version ranges as accessible release notes links routed through openAppHttpLink', () => {
    const openLink = vi
      .spyOn(httpLinkRouting, 'openOwnedHttpLink')
      .mockReturnValue('system-browser')

    const items: AgentCliUpdateToastItem[] = [
      {
        key: 'local:claude',
        hostLabel: null,
        agent: 'claude',
        from: '1.0.0',
        to: '1.2.0',
        status: 'idle',
        manual: null
      },
      {
        key: 'remote:codex',
        hostLabel: 'build-box',
        agent: 'codex',
        from: '0.18.0',
        to: '0.19.0',
        status: 'idle',
        manual: { command: 'npm i -g @openai/codex@latest' }
      }
    ]

    render(<AgentCliUpdateToastList open items={() => items} />)

    const claudeLink = screen.getByRole('link', { name: 'Release notes, Claude Code' })
    expect(claudeLink.getAttribute('href')).toBe(agentCliReleaseNotesUrl('claude'))
    expect(claudeLink.getAttribute('target')).toBe('_blank')
    expect(claudeLink.getAttribute('rel')).toBe('noopener noreferrer')
    expect(claudeLink.getAttribute('title')).toBe('Release notes (1.0.0 → 1.2.0)')
    expect(claudeLink.textContent).toBe('1.0.0 → 1.2.0')

    const codexLink = screen.getByRole('link', { name: 'Release notes, Codex CLI on build-box' })
    expect(codexLink.getAttribute('href')).toBe(agentCliReleaseNotesUrl('codex'))
    expect(codexLink.getAttribute('target')).toBe('_blank')
    expect(codexLink.getAttribute('rel')).toBe('noopener noreferrer')
    expect(codexLink.getAttribute('title')).toBe('Release notes (0.18.0 → 0.19.0)')
    expect(codexLink.textContent).toBe('0.18.0 → 0.19.0')

    fireEvent.click(claudeLink)
    expect(openLink).toHaveBeenCalledTimes(1)
    expect(openLink).toHaveBeenCalledWith(
      agentCliReleaseNotesUrl('claude'),
      expect.objectContaining({ allowRemoteInApp: true })
    )

    fireEvent.click(codexLink)
    expect(openLink).toHaveBeenCalledTimes(2)
    expect(openLink).toHaveBeenLastCalledWith(
      agentCliReleaseNotesUrl('codex'),
      expect.objectContaining({ allowRemoteInApp: true })
    )
  })
})
