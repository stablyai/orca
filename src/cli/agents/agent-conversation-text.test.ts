import { describe, expect, it } from 'vitest'
import { formatAgentConversationRow } from './agent-conversation-text'

describe('formatAgentConversationRow', () => {
  it('renders model controls and bidi formats as literal visible escapes', () => {
    const output = formatAgentConversationRow({
      orcaSessionId: '11111111-1111-4111-8111-111111111111',
      kind: 'chat',
      agent: 'claude',
      model: 'claude\u001b]0;owned\u0007\u202eopus',
      state: 'waiting',
      worktreeId: 'worktree',
      workspace: 'workspace',
      paneKey: 'chat:session',
      title: null,
      lastAssistantMessage: null,
      updatedAt: 0
    })

    expect(output).toContain('  model: claude\\u{1b}]0;owned\\u{7}\\u{202e}opus')
    expect(output).not.toContain('\u001b')
    expect(output).not.toContain('\u0007')
    expect(output).not.toContain('\u202e')
  })

  it('preserves ordinary model text', () => {
    const output = formatAgentConversationRow({
      orcaSessionId: null,
      kind: 'terminal',
      agent: 'claude',
      model: 'claude-opus-4.1',
      state: 'waiting',
      worktreeId: 'worktree',
      workspace: 'workspace',
      paneKey: 'terminal:pty',
      title: null,
      lastAssistantMessage: null,
      updatedAt: 0
    })

    expect(output).toContain('  model: claude-opus-4.1')
  })
})
