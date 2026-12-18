// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { structuredAgentSessionStatusBlock } from '../../../../../../shared/agent-session/view/structured-agent-session-status-block'
import { nativeChatNoticeLook } from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'
import {
  AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION,
  AGENT_SESSION_MODEL_SWITCHED_PRESENTATION
} from '../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'

afterEach(() => {
  cleanup()
})

describe('harness-switched inline notice', () => {
  it('projects a persisted harness-switched status item into the inline divider row', () => {
    const block = structuredAgentSessionStatusBlock({
      kind: 'status',
      presentation: AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION,
      text: 'Switched from Claude to Codex',
      harnessSwitch: {
        fromAgent: 'claude',
        toAgent: 'codex',
        toModel: 'gpt-6.2-sol'
      }
    })

    expect(nativeChatNoticeLook(block)).toEqual({
      kind: 'harness-switched',
      fromAgent: 'claude',
      toAgent: 'codex',
      toModel: 'gpt-6.2-sol',
      sameAgent: false
    })

    render(<NativeChatNoticeRow block={block} />)
    const separator = screen.getByRole('separator', { name: 'Switched from Claude to Codex' })
    expect(separator.textContent).toContain('Claude')
    expect(separator.textContent).toContain('Codex')
  })

  it('projects a same-agent model switch onto the same divider', () => {
    const block = structuredAgentSessionStatusBlock({
      kind: 'status',
      presentation: AGENT_SESSION_MODEL_SWITCHED_PRESENTATION,
      text: 'Switched model from Opus 5.5 to Sonnet 5.5',
      harnessSwitch: {
        fromAgent: 'claude',
        toAgent: 'claude',
        fromModelLabel: 'Opus 5.5',
        toModelLabel: 'Sonnet 5.5',
        changedBy: { at: 1, via: 'cli' }
      }
    })
    expect(nativeChatNoticeLook(block)).toEqual({
      kind: 'harness-switched',
      fromAgent: 'claude',
      toAgent: 'claude',
      fromModelLabel: 'Opus 5.5',
      toModelLabel: 'Sonnet 5.5',
      changedBy: { at: 1, via: 'cli' },
      sameAgent: true
    })
  })

  it('truncates long model labels while the accessible label keeps them whole', () => {
    const fromModelLabel = `Opus ${'long '.repeat(100)}`.trim()
    const toModelLabel = `Sonnet ${'wide '.repeat(100)}`.trim()
    const block = structuredAgentSessionStatusBlock({
      kind: 'status',
      presentation: AGENT_SESSION_MODEL_SWITCHED_PRESENTATION,
      text: 'Switched model',
      harnessSwitch: { fromAgent: 'claude', toAgent: 'claude', fromModelLabel, toModelLabel }
    })
    render(<NativeChatNoticeRow block={block} />)
    const separator = screen.getByRole('separator')
    expect(separator.getAttribute('aria-label')).toBe(
      `Switched from ${fromModelLabel} to ${toModelLabel}`
    )
    for (const label of [fromModelLabel, toModelLabel]) {
      const text = screen.getByText(label)
      expect(text.className).toContain('truncate')
      expect(text.parentElement?.className).toContain('min-w-0')
      expect(text.parentElement?.className).not.toContain('shrink-0')
    }
  })

  it('does not misclassify an ordinary status notice as a harness switch', () => {
    const block = structuredAgentSessionStatusBlock({
      kind: 'status',
      text: 'Context compacted',
      presentation: 'compaction'
    })
    expect(nativeChatNoticeLook(block)).toEqual({ kind: 'compaction', failure: null })
  })
})
