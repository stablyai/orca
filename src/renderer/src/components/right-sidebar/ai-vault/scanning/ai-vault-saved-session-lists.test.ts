import { describe, expect, it } from 'vitest'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { decodeSavedAiVaultSessionList } from './ai-vault-saved-session-lists'

function savedSession(assistantText: string): AiVaultSession {
  return {
    id: 'claude:session-1',
    executionHostId: 'local',
    agent: 'claude',
    sessionId: 'session-1',
    title: 'Check PR',
    cwd: '/repo/app',
    branch: 'main',
    model: null,
    filePath: '/tmp/session-1.jsonl',
    codexHome: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:01:00.000Z',
    modifiedAt: '2026-01-01T00:01:00.000Z',
    messageCount: 2,
    totalTokens: 0,
    previewMessages: [
      { role: 'assistant', text: assistantText, timestamp: '2026-01-01T00:01:00.000Z' }
    ],
    previewMessagesTruncated: true,
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: 'claude --resume session-1',
    subagent: null
  }
}

describe('decodeSavedAiVaultSessionList', () => {
  it('converts legacy format-1 raw Markdown assistant previews to plain text on read', () => {
    const decoded = decodeSavedAiVaultSessionList({
      format: 1,
      savedAt: Date.UTC(2026, 0, 1, 0, 1, 0),
      limit: 50,
      sessions: [savedSession('## **Ready** — keep `**glob**` and [PR](https://orca.so)')]
    })
    expect(decoded?.result.sessions[0]?.previewMessages[0]?.text).toBe(
      'Ready — keep **glob** and PR'
    )
  })

  it('passes format-2 plain-text previews through unchanged without double-stripping', () => {
    const decoded = decodeSavedAiVaultSessionList({
      format: 2,
      savedAt: Date.UTC(2026, 0, 1, 0, 1, 0),
      limit: 50,
      sessions: [savedSession('Ready — keep **glob** and PR')]
    })
    expect(decoded?.result.sessions[0]?.previewMessages[0]?.text).toBe(
      'Ready — keep **glob** and PR'
    )
  })
})
