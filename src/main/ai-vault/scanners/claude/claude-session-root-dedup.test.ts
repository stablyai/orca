import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  initSessionParseCachePersistence,
  resetSessionParseCachePersistenceForTests
} from '../../parse-cache/session-parse-cache-persistence'
import { resetSessionParseCacheForTests } from '../../parse-cache/session-parse-cache-store'
import {
  dedupeScannedSessions,
  ScannedSessionCollection,
  sessionAliasKey
} from '../../parsing/session-root-dedup'
import {
  isolatedScanRoots,
  writeJsonlFile
} from '../../scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions, scanAiVaultSessionsPaged } from '../../session-scanner'
import { claudeSessionAliasKey } from './claude-session-root-dedup'

let tempRoot = ''

afterEach(async () => {
  resetSessionParseCachePersistenceForTests()
  resetSessionParseCacheForTests()
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true })
    tempRoot = ''
  }
})

function claudeCopy(overrides: Partial<AiVaultSession> & { filePath: string }): AiVaultSession {
  const updatedAt = overrides.updatedAt ?? '2026-09-01T10:00:00.000Z'
  return {
    id: `local:claude:shared-session:${overrides.filePath}`,
    executionHostId: 'local',
    agent: 'claude',
    sessionId: 'shared-session',
    title: 'Claude session',
    cwd: '/repo',
    branch: null,
    model: null,
    codexHome: null,
    createdAt: null,
    updatedAt,
    modifiedAt: overrides.modifiedAt ?? updatedAt,
    messageCount: 1,
    totalTokens: 0,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null,
    ...overrides
  }
}

describe('Claude cross-cwd session root dedup (#15485)', () => {
  const olderPopulated = claudeCopy({
    filePath: '/home/dev/.claude/projects/-repo-worktree/shared-session.jsonl',
    messageCount: 2,
    updatedAt: '2026-09-01T10:00:00.000Z'
  })
  const newerPopulated = claudeCopy({
    filePath: '/home/dev/.claude/projects/-repo-root/shared-session.jsonl',
    messageCount: 10,
    updatedAt: '2026-09-02T10:00:00.000Z'
  })
  const newestEmptyStub = claudeCopy({
    filePath: '/home/dev/.claude/projects/-repo-empty/shared-session.jsonl',
    messageCount: 0,
    updatedAt: '2026-09-03T10:00:00.000Z'
  })

  it.each([
    [olderPopulated, newerPopulated, newestEmptyStub],
    [olderPopulated, newestEmptyStub, newerPopulated],
    [newerPopulated, olderPopulated, newestEmptyStub],
    [newerPopulated, newestEmptyStub, olderPopulated],
    [newestEmptyStub, olderPopulated, newerPopulated],
    [newestEmptyStub, newerPopulated, olderPopulated]
  ])('selects the same populated newer copy regardless of scan order (order %#)', (...copies) => {
    const incremental = new ScannedSessionCollection()
    for (const copy of copies) {
      incremental.add(copy)
    }

    expect({
      batch: dedupeScannedSessions(copies),
      incremental: [...incremental.values()]
    }).toEqual({
      batch: [newerPopulated],
      incremental: [newerPopulated]
    })
  })

  it('orders invalid timestamps deterministically behind valid timestamps', () => {
    const valid = claudeCopy({
      filePath: '/home/dev/.claude/projects/-z-repo/shared-session.jsonl',
      messageCount: 2,
      updatedAt: '2026-09-01T10:00:00.000Z'
    })
    const invalid = claudeCopy({
      filePath: '/home/dev/.claude/projects/-a-repo/shared-session.jsonl',
      messageCount: 20,
      updatedAt: 'not-a-date',
      modifiedAt: 'not-a-date'
    })

    expect(dedupeScannedSessions([invalid, valid])).toEqual([valid])
    expect(dedupeScannedSessions([valid, invalid])).toEqual([valid])
  })

  it('collapses duplicates across project dirs on POSIX, Windows, and WSL UNC while isolating boundaries', () => {
    expect(
      sessionAliasKey(claudeCopy({ filePath: '/home/dev/.claude/projects/-a/shared.jsonl' }))
    ).toBe(sessionAliasKey(claudeCopy({ filePath: '/home/dev/.claude/projects/-b/shared.jsonl' })))

    expect(
      claudeSessionAliasKey(
        claudeCopy({ filePath: 'C:\\Users\\dev\\.claude\\projects\\-a\\shared.jsonl' })
      )
    ).toBe(
      claudeSessionAliasKey(
        claudeCopy({ filePath: 'c:/Users/dev/.claude/projects/-b/shared.jsonl' })
      )
    )

    expect(
      claudeSessionAliasKey(
        claudeCopy({
          filePath: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\.claude\\projects\\-a\\shared.jsonl'
        })
      )
    ).toBe(
      claudeSessionAliasKey(
        claudeCopy({
          filePath: '\\\\wsl$\\Ubuntu\\home\\dev\\.claude\\projects\\-b\\shared.jsonl'
        })
      )
    )

    const baseKey = claudeSessionAliasKey(
      claudeCopy({ filePath: '/home/dev/.claude/projects/-a/shared.jsonl' })
    )
    expect(baseKey).not.toBeNull()
    expect(
      claudeSessionAliasKey(
        claudeCopy({
          executionHostId: 'ssh:box',
          filePath: '/home/dev/.claude/projects/-a/shared.jsonl'
        })
      )
    ).not.toBe(baseKey)
    expect(
      claudeSessionAliasKey(
        claudeCopy({ filePath: '/home/dev/.claude-work/projects/-a/shared.jsonl' })
      )
    ).not.toBe(baseKey)
    expect(
      claudeSessionAliasKey(claudeCopy({ filePath: '/tmp/caf\u00e9/projects/-a/shared.jsonl' }))
    ).not.toBe(
      claudeSessionAliasKey(claudeCopy({ filePath: '/tmp/cafe\u0301/projects/-b/shared.jsonl' }))
    )
    expect(
      claudeSessionAliasKey(
        claudeCopy({
          filePath: '\\\\wsl.localhost\\Ubuntu\\tmp\\caf\u00e9\\projects\\-a\\shared.jsonl'
        })
      )
    ).not.toBe(
      claudeSessionAliasKey(
        claudeCopy({
          filePath: '\\\\wsl.localhost\\Ubuntu\\tmp\\cafe\u0301\\projects\\-b\\shared.jsonl'
        })
      )
    )
    expect(
      claudeSessionAliasKey(
        claudeCopy({
          filePath: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\.claude\\projects\\-a\\shared.jsonl'
        })
      )
    ).not.toBe(
      claudeSessionAliasKey(
        claudeCopy({
          filePath: '\\\\wsl.localhost\\Debian\\home\\dev\\.claude\\projects\\-a\\shared.jsonl'
        })
      )
    )
    expect(
      claudeSessionAliasKey(
        claudeCopy({
          filePath: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\.claude\\projects\\-a\\shared.jsonl'
        })
      )
    ).not.toBe(baseKey)

    expect(
      claudeSessionAliasKey(
        claudeCopy({
          filePath: '/home/dev/.claude/projects/-a/shared/subagents/agent-1.jsonl'
        })
      )
    ).toBeNull()
    expect(
      claudeSessionAliasKey(claudeCopy({ filePath: '/home/dev/.claude/projects/-a/agent-1.jsonl' }))
    ).toBeNull()
    expect(
      claudeSessionAliasKey(
        claudeCopy({
          filePath: '/home/dev/.claude/projects/-a/shared.jsonl',
          subagent: {
            parentSessionId: 'parent-1',
            agentType: null,
            status: null
          }
        })
      )
    ).toBeNull()
    expect(
      claudeSessionAliasKey(
        claudeCopy({
          filePath: '/home/dev/.claude/projects/-a/shared.jsonl#orca-journal:entry-1'
        })
      )
    ).toBeNull()
  })

  it('collapses cross-cwd duplicate transcripts within the parse candidate window and in paged scans', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-claude-dedup-'))
    const roots = isolatedScanRoots(tempRoot)
    const sharedId = '11111111-2222-4333-8444-555555555555'
    const otherId = '66666666-7777-4888-8999-aaaaaaaaaaaa'

    await writeJsonlFile(join(roots.claudeProjectsDir, '-repo-a', `${sharedId}.jsonl`), [
      {
        type: 'user',
        sessionId: sharedId,
        cwd: '/repo-a',
        timestamp: '2026-09-01T10:00:00.000Z',
        message: { role: 'user', content: 'first prompt' }
      }
    ])
    await writeJsonlFile(join(roots.claudeProjectsDir, '-repo-b', `${sharedId}.jsonl`), [
      {
        type: 'user',
        sessionId: sharedId,
        cwd: '/repo-b',
        timestamp: '2026-09-01T10:00:00.000Z',
        message: { role: 'user', content: 'first prompt' }
      },
      {
        type: 'assistant',
        sessionId: sharedId,
        cwd: '/repo-b',
        timestamp: '2026-09-02T10:00:00.000Z',
        message: { role: 'assistant', content: [{ type: 'text', text: 'continued reply' }] }
      }
    ])
    await writeJsonlFile(join(roots.claudeProjectsDir, '-repo-c', `${otherId}.jsonl`), [
      {
        type: 'user',
        sessionId: otherId,
        cwd: '/repo-c',
        timestamp: '2026-09-01T12:00:00.000Z',
        message: { role: 'user', content: 'unrelated session' }
      }
    ])

    const whole = await scanAiVaultSessions({ ...roots, platform: 'linux', limit: 2 })
    expect(whole.sessions.map((session) => [session.sessionId, session.cwd])).toEqual([
      [sharedId, '/repo-b'],
      [otherId, '/repo-c']
    ])

    initSessionParseCachePersistence({
      filePath: join(tempRoot, 'cache', 'cache.json'),
      appVersion: 'test'
    })
    const paged = await scanAiVaultSessionsPaged({ ...roots, platform: 'linux', unlimited: true })
    const pagedRows: AiVaultSession[] = paged.pages ? [] : paged.result.sessions
    for await (const page of paged.pages?.(10) ?? []) {
      pagedRows.push(...page)
    }
    expect(pagedRows.map((session) => [session.sessionId, session.cwd])).toEqual([
      [sharedId, '/repo-b'],
      [otherId, '/repo-c']
    ])
  })
})
