import { describe, expect, it } from 'vitest'
import {
  agentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../../../src/shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../../src/shared/agent-session/failures/agent-session-failure-words'
import { AGENT_SESSION_RESTART_CONTINUATION_NOTE } from '../../../../../../src/shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { nativeChatNoticeSignIn } from './native-chat-notice-sign-in'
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

it('settles a folded managed sign-in by its failure id while retaining the restart outcome until then', () => {
  const notice = (signedInRow: string | null, unresolvedFailureRows?: Set<string>) =>
    nativeChatNoticeSignIn({
      failure: agentSessionFailureFact('notSignedIn', { account: 'managed' }),
      rowId: 'first-attempt',
      restartFailureId: 'failed-retry',
      names: {
        hostName: null,
        agentName: 'Claude',
        unresolvedFailureRows,
        accountSignIn: { signedInRow, signIn: () => {} }
      },
      lineText: 'Restart outcome',
      failureDetail: 'Sign-in cause',
      t
    })
  expect(notice('first-attempt')).toMatchObject({
    signedIn: false,
    shownText: 'Restart outcome',
    detail: 'Sign-in cause'
  })
  expect(notice('failed-retry')).toMatchObject({
    signedIn: true,
    signIn: null,
    detail: undefined
  })
  expect(notice(null, new Set())).toMatchObject({
    resolved: true,
    shownText: '[chat.restartNote.resolved]',
    signIn: null,
    detail: undefined
  })
})
