import { describe, expect, it } from 'vitest'
import {
  agentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../../../src/shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../../src/shared/agent-session/failures/agent-session-failure-words'
import { AGENT_SESSION_FAILURE_COPY } from '../../../../../../src/shared/agent-session/failures/agent-session-failure-copy'
import { AGENT_SESSION_RESTART_CONTINUATION_NOTE } from '../../../../../../src/shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { noticeLineText } from './native-chat-notice-line-text'
import englishCatalog from '../../../../i18n/locales/en.json'

// Shipped host English that journal rows already hold; the phone must keep matching it exactly.
const SHIPPED_RESTORED_WITH_HISTORY =
  "Antigravity couldn't reopen its earlier session, so this chat continues in a new conversation that includes its earlier messages."
const MCP_REPLACEMENT = AGENT_SESSION_FAILURE_COPY.sessionReplacedForMcpServers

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

  it('translates a legacy row holding the shipped English', () => {
    expect(hostRow().text).toBe(SHIPPED_RESTORED_WITH_HISTORY)
    expect(
      lineText(SHIPPED_RESTORED_WITH_HISTORY, agentSessionFailureFact('sessionRestoredWithHistory'))
    ).toBe('[session.failure.sessionRestoredWithHistory|Antigravity]')
  })

  it('translates the host words for a deliberate MCP replacement', () => {
    const row = agentSessionFailureWords(agentSessionFailureFact('sessionReplacedForMcpServers'), {
      surface: 'row',
      agentName: 'Antigravity'
    })
    expect(row.text).toBe(MCP_REPLACEMENT)
    expect(lineText(row.text, row.failure)).toBe('[session.failure.sessionReplacedForMcpServers]')
    expect(lineText(row.text, row.failure, 'Other')).toBe(
      '[session.failure.sessionReplacedForMcpServers]'
    )
    expect(lineText(`${row.text} (session abc123)`, row.failure)).toBe(
      `${row.text} (session abc123)`
    )
  })

  it('shows host words verbatim for a fact kind this build does not know', () => {
    const newer: AgentSessionFailureFact = JSON.parse('{"kind":"someFutureKind"}')
    expect(lineText(MCP_REPLACEMENT, newer)).toBe(MCP_REPLACEMENT)
  })

  it('ships English defaults for both loss sentences', () => {
    const words = englishCatalog.session.failure
    expect(words.sessionReplacedForMcpServers).toBe(MCP_REPLACEMENT)
    expect(words.sessionRestoredWithHistory).toBe(
      "{{agent}} couldn't reopen its earlier session, so this chat continues in a new conversation that includes its earlier messages."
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
