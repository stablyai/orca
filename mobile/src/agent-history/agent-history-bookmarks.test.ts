import { describe, expect, it } from 'vitest'
import {
  AI_VAULT_AGENTS,
  type AiVaultSession
} from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import { aiVaultBookmarkKey } from '../../../src/shared/ai-vault/bookmarks/ai-vault-bookmarks'
import { translate } from '../i18n/mobile-i18n'
import { buildMobileAgentHistorySections } from './agent-history-sections'
import { mobileAiVaultScanScopeArgs } from './agent-history-scope-paths'

function session(sessionId: string, cwd: string): AiVaultSession {
  return {
    id: `claude:${sessionId}`,
    executionHostId: 'local',
    agent: 'claude',
    sessionId,
    title: `Session ${sessionId}`,
    cwd,
    branch: null,
    model: null,
    filePath: `/home/ada/.claude/${sessionId}.jsonl`,
    codexHome: null,
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-06-29T00:00:00.000Z',
    messageCount: 2,
    totalTokens: 10,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null
  }
}

const sessions = [
  session('here', '/repos/app'),
  session('elsewhere', '/repos/billing'),
  session('not-bookmarked', '/repos/app')
]

function listedIds(scope: 'workspace' | 'bookmarks'): string[] {
  return buildMobileAgentHistorySections(
    sessions,
    {
      query: '',
      agents: AI_VAULT_AGENTS,
      sort: 'updated',
      scope,
      scopeFilterPaths: ['/repos/app'],
      activeWorktreePath: '/repos/app',
      bookmarkKeys: new Set(
        ['here', 'elsewhere'].map((sessionId) => aiVaultBookmarkKey({ agent: 'claude', sessionId }))
      ),
      now: Date.parse('2026-06-30T00:00:00.000Z')
    },
    translate
  ).flatMap((section) => section.data.map((card) => card.id))
}

describe('agent history bookmarks', () => {
  it('lists bookmarked sessions from every folder in the Bookmarks scope', () => {
    expect(listedIds('bookmarks').sort()).toEqual(['claude:elsewhere', 'claude:here'])
  })

  it('leaves the other scopes to their own filters', () => {
    expect(listedIds('workspace').sort()).toEqual(['claude:here', 'claude:not-bookmarked'])
  })

  it('scans only the bookmarked folders when they cover every bookmark', () => {
    expect(mobileAiVaultScanScopeArgs('bookmarks', ['/repos/app'], true)).toEqual({
      scopePaths: ['/repos/app'],
      scopeOnly: true
    })
    // Not every bookmark has a folder: the host keeps its recency scan as well.
    expect(mobileAiVaultScanScopeArgs('bookmarks', ['/repos/app'], false).scopeOnly ?? false).toBe(
      false
    )
  })
})
