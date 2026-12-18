import { describe, expect, it } from 'vitest'
import { AGENT_SESSION_FAILURE_COPY } from '../../../../shared/agent-session/failures/agent-session-failure-copy'
import { acpSessionNotRestoredItem, acpSessionNotRestoredRow } from './acp-session-reopen-failure'

describe('acpSessionNotRestoredRow', () => {
  it.each([
    [
      'mcp-servers-changed',
      'sessionReplacedForMcpServers',
      AGENT_SESSION_FAILURE_COPY.sessionReplacedForMcpServers
    ],
    [
      'restore-failed-catch-up',
      'sessionRestoredWithHistory',
      "Antigravity couldn't reopen its earlier session, so this chat continues in a new conversation that includes its earlier messages."
    ]
  ] as const)('maps %s to %s', (reason, kind, text) => {
    const [row] = acpSessionNotRestoredRow('lost-key', 'provider-session', 'Antigravity', reason)
    expect(row).toMatchObject({
      type: 'item.update',
      item: acpSessionNotRestoredItem('lost-key'),
      lossWarning: true,
      body: { kind: 'status', tone: 'warning', text, failure: { kind } },
      join: { thread: 'provider-session' }
    })
  })
})
