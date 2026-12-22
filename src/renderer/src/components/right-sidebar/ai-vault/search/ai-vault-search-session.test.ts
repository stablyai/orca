import { describe, expect, it } from 'vitest'
import { aiVaultSessionLogFilePath } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-log-resource'
import { aiVaultSearchHitToSession } from './ai-vault-search-session'

describe('aiVaultSearchHitToSession', () => {
  it('carries source.logFilePath into Freehand session log resolution without history hydration', () => {
    const session = aiVaultSearchHitToSession(
      {
        agent: 'freehand',
        sessionId: '20261222-110429-cdbc78',
        title: 'Searchable Freehand session',
        cwd: '/Users/dev/project',
        branch: null,
        updatedAt: '2026-12-22T03:05:08.000Z',
        messageCount: 2,
        score: 1,
        evidence: null,
        resumeCommand: 'freehand --resume 20261222-110429-cdbc78',
        source: {
          presence: 'present',
          filePath: '/Users/dev/.freehand/sessions/20261222-110429-cdbc78/session.json',
          logFilePath: '/Users/dev/.freehand/sessions/20261222-110429-cdbc78/log/journal.jsonl'
        }
      },
      'local'
    )

    expect(session.logFilePath).toBe(
      '/Users/dev/.freehand/sessions/20261222-110429-cdbc78/log/journal.jsonl'
    )
    expect(aiVaultSessionLogFilePath(session)).toBe(
      '/Users/dev/.freehand/sessions/20261222-110429-cdbc78/log/journal.jsonl'
    )
  })
})
