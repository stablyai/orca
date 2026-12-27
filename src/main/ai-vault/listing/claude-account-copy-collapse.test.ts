import { describe, expect, it } from 'vitest'
import type { AiVaultScannedSession } from '../scanners/claude/claude-account-copy-facts'
import { collapseClaudeAccountCopies } from './claude-account-copy-collapse'

function session(
  sessionId: string,
  day: number,
  owner: string,
  source?: string,
  agent: AiVaultScannedSession['agent'] = 'claude'
): AiVaultScannedSession {
  return {
    id: `local:${agent}:${sessionId}`,
    executionHostId: 'local',
    agent,
    sessionId,
    title: sessionId,
    cwd: null,
    branch: null,
    model: null,
    filePath: `/sessions/${sessionId}.jsonl`,
    codexHome: null,
    createdAt: null,
    updatedAt: null,
    modifiedAt: `2026-01-0${day}T00:00:00.000Z`,
    messageCount: 1,
    totalTokens: 0,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null,
    claudeOwnerAccountUuid: owner,
    ...(source ? { claudeForkedFromSessionId: source } : {})
  }
}

const summary = (sessions: AiVaultScannedSession[]) =>
  collapseClaudeAccountCopies(sessions).map((row) => [row.sessionId, row.accountCopyCount])

describe('collapseClaudeAccountCopies', () => {
  it('lists a chain of account copies once, as its newest member', () => {
    const rows = collapseClaudeAccountCopies([
      session('a', 1, 'one'),
      session('c', 3, 'one', 'b'),
      session('b', 2, 'two', 'a')
    ])

    expect(rows.map((row) => [row.sessionId, row.accountCopyCount])).toEqual([['c', 2]])
    expect(rows[0]).not.toHaveProperty('claudeOwnerAccountUuid')
    expect(rows[0]).not.toHaveProperty('claudeForkedFromSessionId')
  })

  it('keeps a same-owner fork and a copy of an unlisted source separate', () => {
    expect(
      summary([
        session('a', 1, 'one'),
        session('fork', 2, 'one', 'a'),
        session('orphan', 3, 'two', 'gone')
      ])
    ).toEqual([
      ['a', undefined],
      ['fork', undefined],
      ['orphan', undefined]
    ])
  })

  it('leaves other agents alone', () => {
    expect(
      summary([session('a', 1, 'one', undefined, 'codex'), session('b', 2, 'two', 'a', 'codex')])
    ).toEqual([
      ['a', undefined],
      ['b', undefined]
    ])
  })
})
