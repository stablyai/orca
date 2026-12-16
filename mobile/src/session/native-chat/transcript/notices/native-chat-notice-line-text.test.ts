import { describe, expect, it } from 'vitest'
import {
  agentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../../../src/shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../../src/shared/agent-session/failures/agent-session-failure-words'
import { AGENT_SESSION_RESTART_CONTINUATION_NOTE } from '../../../../../../src/shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { noticeLineText } from './native-chat-notice-line-text'

const t: Translate = (key, _fallback, options) =>
  `[${key}${options?.agent ? `|${String(options.agent)}` : ''}]`

function hostRow() {
  return agentSessionFailureWords(agentSessionFailureFact('sessionRestoredWithHistory'), {
    surface: 'row',
    agentName: 'Antigravity'
  })
}

function lineText(
  text: string,
  failure: AgentSessionFailureFact | undefined,
  agentName = 'Antigravity'
): string {
  return noticeLineText({ type: 'text', text, failure }, { hostName: null, agentName }, t)
}

describe('noticeLineText', () => {
  it('translates the host words for a restored-with-history session', () => {
    const row = hostRow()
    expect(lineText(row.text, row.failure)).toBe(
      '[session.failure.sessionRestoredWithHistory|Antigravity]'
    )
  })

  it('translates the host words for an MCP replacement', () => {
    const row = agentSessionFailureWords(agentSessionFailureFact('sessionReplacedForMcpServers'), {
      surface: 'row',
      agentName: 'Antigravity'
    })
    expect(lineText(row.text, row.failure)).toBe('[session.failure.sessionReplacedForMcpServers]')
  })

  it('translates the host words for an unavailable bot Claude account', () => {
    const row = agentSessionFailureWords(agentSessionFailureFact('claudeBotAccountUnavailable'), {
      surface: 'row',
      agentName: 'Claude'
    })
    expect(lineText(row.text, row.failure, 'Claude')).toBe(
      '[session.failure.claudeBotAccountUnavailable]'
    )
  })

  it('keeps host text the fact does not fully describe', () => {
    const row = hostRow()
    const withExtra = `${row.text} (session abc123)`
    expect(lineText(withExtra, row.failure)).toBe(withExtra)
    expect(lineText(row.text, row.failure, 'Other')).toBe(row.text)
  })

  it('keeps plain host text and still translates restart notes', () => {
    expect(lineText('Agent restarted by the host.', undefined)).toBe('Agent restarted by the host.')
    expect(lineText(AGENT_SESSION_RESTART_CONTINUATION_NOTE, undefined)).toBe(
      '[chat.restartNote.continued]'
    )
  })
})
