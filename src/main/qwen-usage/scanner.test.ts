import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resetQwenSessionCwdIndexCacheForTests } from './qwen-session-cwd-index'
import { scanQwenUsageFiles } from './scanner'

let root: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-qwen-usage-scan-')))
  resetQwenSessionCwdIndexCacheForTests()
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('scanQwenUsageFiles', () => {
  it('aggregates token usage from monthly jsonl shards with worktree attribution', async () => {
    const qwenHome = join(root, 'qwen-home')
    const usageDir = join(qwenHome, 'usage')
    mkdirSync(usageDir, { recursive: true })
    const worktreePath = join(root, 'repo', 'wt-1')
    mkdirSync(worktreePath, { recursive: true })
    writeFileSync(
      join(usageDir, 'token-usage-2025-06.jsonl'),
      `${[
        JSON.stringify({
          schemaVersion: 1,
          id: 'e1',
          sessionId: 'sess-1',
          timestamp: '2025-06-15T10:00:00.000Z',
          model: 'qwen3',
          authType: 'openai',
          inputTokens: 100,
          outputTokens: 20,
          cachedTokens: 10,
          thoughtsTokens: 5
        }),
        JSON.stringify({
          schemaVersion: 1,
          id: 'e2',
          sessionId: 'sess-1',
          timestamp: '2025-06-15T11:00:00.000Z',
          model: 'qwen3',
          inputTokens: 50,
          outputTokens: 10
        })
      ].join('\n')}\n`,
      'utf8'
    )
    mkdirSync(join(qwenHome, 'projects', 'app', 'chats'), { recursive: true })
    writeFileSync(
      join(qwenHome, 'projects', 'app', 'chats', 'sess-1.jsonl'),
      `${JSON.stringify({ cwd: worktreePath })}\n`,
      'utf8'
    )

    const result = await scanQwenUsageFiles(
      [{ repoId: 'repo-1', worktreeId: 'wt-1', path: worktreePath, displayName: 'wt-1' }],
      [],
      undefined,
      [qwenHome]
    )

    expect(result.processedFiles).toHaveLength(1)
    expect(result.sessions).toHaveLength(1)
    expect(result.sessions[0]).toMatchObject({
      sessionId: 'sess-1',
      primaryWorktreeId: 'wt-1',
      eventCount: 2,
      totalInputTokens: 150,
      totalCachedInputTokens: 10,
      totalOutputTokens: 30,
      totalReasoningOutputTokens: 5,
      totalTokens: 180
    })
    expect(result.dailyAggregates[0]).toMatchObject({
      day: '2025-06-15',
      inputTokens: 150,
      cachedInputTokens: 10,
      outputTokens: 30,
      reasoningOutputTokens: 5,
      totalTokens: 180
    })
  })

  it('attributes calls from usage_record project paths without adding rollup tokens', async () => {
    const qwenHome = join(root, 'qwen-home')
    const usageDir = join(qwenHome, 'usage')
    mkdirSync(usageDir, { recursive: true })
    const recordedWorktree = join(root, 'repo', 'from-record')
    const liveWorktree = join(root, 'repo', 'from-chat')
    mkdirSync(recordedWorktree, { recursive: true })
    mkdirSync(liveWorktree, { recursive: true })
    writeFileSync(
      join(usageDir, 'token-usage-2025-08.jsonl'),
      `${[
        JSON.stringify({
          schemaVersion: 1,
          id: 'call-record',
          sessionId: 'sess-record',
          timestamp: '2025-08-02T08:00:00.000Z',
          model: 'qwen3-coder',
          authType: 'openai',
          inputTokens: 30,
          outputTokens: 10,
          cachedTokens: 4,
          thoughtsTokens: 2
        }),
        JSON.stringify({
          schemaVersion: 1,
          id: 'call-live',
          sessionId: 'sess-live',
          timestamp: '2025-08-02T09:00:00.000Z',
          inputTokens: 8,
          outputTokens: 2
        })
      ].join('\n')}\n`,
      'utf8'
    )
    writeFileSync(
      join(qwenHome, 'usage_record.jsonl'),
      `${JSON.stringify({
        sessionId: 'sess-record',
        project: recordedWorktree,
        models: { 'qwen3-coder': { inputTokens: 1_000_000, outputTokens: 1_000_000 } }
      })}\n`,
      'utf8'
    )
    mkdirSync(join(qwenHome, 'projects', 'app', 'chats'), { recursive: true })
    writeFileSync(
      join(qwenHome, 'projects', 'app', 'chats', 'sess-live.jsonl'),
      `${JSON.stringify({ cwd: liveWorktree })}\n`,
      'utf8'
    )

    const result = await scanQwenUsageFiles(
      [
        {
          repoId: 'repo-1',
          worktreeId: 'wt-record',
          path: recordedWorktree,
          displayName: 'from-record'
        },
        { repoId: 'repo-1', worktreeId: 'wt-live', path: liveWorktree, displayName: 'from-chat' }
      ],
      [],
      undefined,
      [qwenHome]
    )

    const byId = new Map(result.sessions.map((session) => [session.sessionId, session]))
    expect(byId.get('sess-record')).toMatchObject({
      primaryWorktreeId: 'wt-record',
      eventCount: 1,
      totalTokens: 40,
      totalCachedInputTokens: 4,
      totalReasoningOutputTokens: 2
    })
    expect(byId.get('sess-live')).toMatchObject({
      primaryWorktreeId: 'wt-live',
      eventCount: 1,
      totalTokens: 10
    })
    expect(result.sessions.reduce((sum, session) => sum + session.totalTokens, 0)).toBe(50)
  })

  it('reparses when project chat metadata arrives after the usage shard was cached', async () => {
    const qwenHome = join(root, 'qwen-home')
    const usageDir = join(qwenHome, 'usage')
    const worktreePath = join(root, 'repo', 'late-meta')
    mkdirSync(usageDir, { recursive: true })
    mkdirSync(worktreePath, { recursive: true })
    const shard = join(usageDir, 'token-usage-2025-09.jsonl')
    writeFileSync(
      shard,
      `${JSON.stringify({
        schemaVersion: 1,
        id: 'late-1',
        sessionId: 'sess-late',
        timestamp: '2025-09-01T00:00:00.000Z',
        inputTokens: 12,
        outputTokens: 3
      })}\n`,
      'utf8'
    )

    const worktrees = [{ repoId: 'r', worktreeId: 'w', path: worktreePath, displayName: 'late' }]
    const first = await scanQwenUsageFiles(worktrees, [], undefined, [qwenHome])
    expect(first.sessions[0]?.primaryWorktreeId).toBeNull()

    mkdirSync(join(qwenHome, 'projects', 'app', 'chats'), { recursive: true })
    writeFileSync(
      join(qwenHome, 'projects', 'app', 'chats', 'sess-late.jsonl'),
      `${JSON.stringify({ cwd: worktreePath })}\n`,
      'utf8'
    )
    resetQwenSessionCwdIndexCacheForTests()
    const second = await scanQwenUsageFiles(worktrees, first.processedFiles, undefined, [qwenHome])

    expect(second.sessions[0]).toMatchObject({
      sessionId: 'sess-late',
      primaryWorktreeId: 'w',
      totalTokens: 15
    })
  })

  it('appends to a shard incrementally without double counting', async () => {
    const qwenHome = join(root, 'qwen-home')
    const usageDir = join(qwenHome, 'usage')
    mkdirSync(usageDir, { recursive: true })
    const shard = join(usageDir, 'token-usage-2025-07.jsonl')
    writeFileSync(
      shard,
      `${JSON.stringify({
        schemaVersion: 1,
        id: 'dup-1',
        sessionId: 'sess-dup',
        timestamp: '2025-07-01T00:00:00.000Z',
        inputTokens: 30,
        outputTokens: 10
      })}\n`,
      'utf8'
    )

    const worktrees = [
      { repoId: 'r', worktreeId: 'w', path: join(root, 'missing'), displayName: 'w' }
    ]
    const first = await scanQwenUsageFiles(worktrees, [], undefined, [qwenHome])
    appendFileSync(
      shard,
      `${JSON.stringify({
        schemaVersion: 1,
        id: 'dup-2',
        sessionId: 'sess-dup',
        timestamp: '2025-07-01T01:00:00.000Z',
        inputTokens: 5,
        outputTokens: 2
      })}\n`
    )
    const second = await scanQwenUsageFiles(worktrees, first.processedFiles, undefined, [qwenHome])

    expect(second.sessions[0]?.totalTokens).toBe(47)
    expect(second.sessions[0]?.eventCount).toBe(2)
  })

  it('reclaims events when a rewritten shard invalidates the saved checkpoint', async () => {
    const qwenHome = join(root, 'qwen-home')
    const usageDir = join(qwenHome, 'usage')
    mkdirSync(usageDir, { recursive: true })
    const shard = join(usageDir, 'token-usage-2025-08.jsonl')
    const line = (id: string, inputTokens: number, outputTokens: number): string =>
      `${JSON.stringify({
        schemaVersion: 1,
        id,
        sessionId: 'sess-rewrite',
        timestamp: '2025-08-01T00:00:00.000Z',
        inputTokens,
        outputTokens
      })}\n`
    // Large enough that a later shorter rewrite falls below the saved parse offset.
    writeFileSync(shard, `${line('E', 10, 0)}${line('X', 1, 0)}${' '.repeat(16_384)}\n`, 'utf8')

    const worktrees = [
      { repoId: 'r', worktreeId: 'w', path: join(root, 'missing'), displayName: 'w' }
    ]
    const first = await scanQwenUsageFiles(worktrees, [], undefined, [qwenHome])
    expect(first.processedFiles[0]?.parseCheckpoint).toBeTruthy()

    writeFileSync(shard, `${line('E', 10, 0)}${line('F', 20, 0)}`, 'utf8')
    const second = await scanQwenUsageFiles(worktrees, first.processedFiles, undefined, [qwenHome])

    expect(second.sessions[0]?.totalTokens).toBe(30)
    expect(second.sessions[0]?.eventCount).toBe(2)
  })

  it('discovers shards from multiple runtime roots', async () => {
    const primary = join(root, 'primary')
    const managed = join(root, 'managed-account')
    for (const home of [primary, managed]) {
      mkdirSync(join(home, 'usage'), { recursive: true })
    }
    writeFileSync(
      join(primary, 'usage', 'token-usage-2025-05.jsonl'),
      `${JSON.stringify({
        schemaVersion: 1,
        id: 'p1',
        sessionId: 'sess-p',
        timestamp: '2025-05-01T00:00:00.000Z',
        inputTokens: 1,
        outputTokens: 1
      })}\n`,
      'utf8'
    )
    writeFileSync(
      join(managed, 'usage', 'token-usage-2025-05.jsonl'),
      `${JSON.stringify({
        schemaVersion: 1,
        id: 'm1',
        sessionId: 'sess-m',
        timestamp: '2025-05-01T01:00:00.000Z',
        inputTokens: 2,
        outputTokens: 3
      })}\n`,
      'utf8'
    )

    const result = await scanQwenUsageFiles(
      [{ repoId: 'r', worktreeId: 'w', path: join(root, 'missing'), displayName: 'w' }],
      [],
      undefined,
      [primary, managed]
    )

    expect(result.processedFiles).toHaveLength(2)
    expect(result.sessions.reduce((sum, session) => sum + session.totalTokens, 0)).toBe(7)
  })

  it.skipIf(process.platform === 'win32')(
    'follows a symlinked token-usage shard into the scan',
    async () => {
      const qwenHome = join(root, 'qwen-home')
      const usageDir = join(qwenHome, 'usage')
      mkdirSync(usageDir, { recursive: true })
      const realShard = join(root, 'real-token-usage-2025-04.jsonl')
      writeFileSync(
        realShard,
        `${JSON.stringify({
          schemaVersion: 1,
          id: 'link-1',
          sessionId: 'sess-link',
          timestamp: '2025-04-01T00:00:00.000Z',
          inputTokens: 40,
          outputTokens: 10
        })}\n`,
        'utf8'
      )
      symlinkSync(realShard, join(usageDir, 'token-usage-2025-04.jsonl'))

      const result = await scanQwenUsageFiles(
        [{ repoId: 'r', worktreeId: 'w', path: join(root, 'missing'), displayName: 'w' }],
        [],
        undefined,
        [qwenHome]
      )

      expect(result.processedFiles).toHaveLength(1)
      expect(result.sessions[0]?.totalTokens).toBe(50)
    }
  )

  it('does not double count when a new shard claims a resumed checkpoint prefix key', async () => {
    const qwenHome = join(root, 'qwen-home')
    const usageDir = join(qwenHome, 'usage')
    mkdirSync(usageDir, { recursive: true })
    const laterShard = join(usageDir, 'token-usage-2025-10.jsonl')
    const sharedEvent = {
      schemaVersion: 1,
      id: 'shared-event',
      sessionId: 'sess-shared',
      timestamp: '2025-10-01T00:00:00.000Z',
      inputTokens: 10,
      outputTokens: 0
    }
    const appendedEvent = { ...sharedEvent, id: 'appended-event', inputTokens: 5 }
    const line = `${JSON.stringify(sharedEvent)}\n`
    writeFileSync(laterShard, `${line}${' '.repeat(16_384)}\n`, 'utf8')

    const worktrees = [
      { repoId: 'r', worktreeId: 'w', path: join(root, 'missing'), displayName: 'w' }
    ]
    const first = await scanQwenUsageFiles(worktrees, [], undefined, [qwenHome])
    expect(first.sessions[0]?.totalTokens).toBe(10)
    expect(first.processedFiles[0]?.parseCheckpoint).toBeTruthy()

    // The earlier shard claims the key first; the later shard then resumes past its prefix.
    writeFileSync(join(usageDir, 'token-usage-2025-09.jsonl'), line, 'utf8')
    appendFileSync(laterShard, `${JSON.stringify(appendedEvent)}\n`, 'utf8')

    const second = await scanQwenUsageFiles(worktrees, first.processedFiles, undefined, [qwenHome])
    expect(second.sessions.reduce((sum, session) => sum + session.totalTokens, 0)).toBe(15)
  })

  it('reclaims deferred usage when a later owner shard drops the event before the earlier shard', async () => {
    const qwenHome = join(root, 'qwen-home')
    const usageDir = join(qwenHome, 'usage')
    mkdirSync(usageDir, { recursive: true })
    const earlierDeferredShard = join(usageDir, 'token-usage-2025-09.jsonl')
    const laterOwnerShard = join(usageDir, 'token-usage-2025-10.jsonl')
    const retainedEvent = {
      schemaVersion: 1,
      id: 'retained-event',
      sessionId: 'sess-retained',
      timestamp: '2025-09-01T00:00:00.000Z',
      inputTokens: 10,
      outputTokens: 0
    }
    const reclaimedEvent = {
      schemaVersion: 1,
      id: 'reclaimed-event',
      sessionId: 'sess-reclaimed',
      timestamp: '2025-09-01T01:00:00.000Z',
      inputTokens: 10,
      outputTokens: 0
    }
    const bothLines = `${JSON.stringify(retainedEvent)}\n${JSON.stringify(reclaimedEvent)}\n`
    writeFileSync(laterOwnerShard, bothLines, 'utf8')

    const worktrees = [
      { repoId: 'r', worktreeId: 'w', path: join(root, 'missing'), displayName: 'w' }
    ]
    const first = await scanQwenUsageFiles(worktrees, [], undefined, [qwenHome])
    expect(first.sessions.reduce((sum, session) => sum + session.totalTokens, 0)).toBe(20)

    writeFileSync(earlierDeferredShard, bothLines, 'utf8')
    const second = await scanQwenUsageFiles(worktrees, first.processedFiles, undefined, [qwenHome])
    expect(second.sessions.reduce((sum, session) => sum + session.totalTokens, 0)).toBe(20)
    expect(
      second.processedFiles.find((file) => file.path === earlierDeferredShard)?.hasDeferredClaims
    ).toBe(true)

    writeFileSync(laterOwnerShard, `${JSON.stringify(retainedEvent)}\n`, 'utf8')
    const third = await scanQwenUsageFiles(worktrees, second.processedFiles, undefined, [qwenHome])
    expect(third.sessions.reduce((sum, session) => sum + session.totalTokens, 0)).toBe(20)
    expect(
      third.processedFiles.find((file) => file.path === earlierDeferredShard)?.ownedEventKeys
    ).toContain('reclaimed-event')

    const fourth = await scanQwenUsageFiles(worktrees, third.processedFiles, undefined, [qwenHome])
    expect(fourth.sessions.reduce((sum, session) => sum + session.totalTokens, 0)).toBe(20)
  })

  it('does not double count when a deferred shard reclaims while the prior owner appends', async () => {
    const qwenHome = join(root, 'qwen-home')
    const usageDir = join(qwenHome, 'usage')
    mkdirSync(usageDir, { recursive: true })
    const earlierDeferredShard = join(usageDir, 'token-usage-2025-09.jsonl')
    const laterOwnerShard = join(usageDir, 'token-usage-2025-10.jsonl')
    const retainedEvent = {
      schemaVersion: 1,
      id: 'retained-event',
      sessionId: 'sess-retained',
      timestamp: '2025-09-01T00:00:00.000Z',
      inputTokens: 10,
      outputTokens: 0
    }
    const reclaimedEvent = {
      schemaVersion: 1,
      id: 'reclaimed-event',
      sessionId: 'sess-reclaimed',
      timestamp: '2025-09-01T01:00:00.000Z',
      inputTokens: 10,
      outputTokens: 0
    }
    const appendedEvent = {
      schemaVersion: 1,
      id: 'appended-event',
      sessionId: 'sess-appended',
      timestamp: '2025-10-02T00:00:00.000Z',
      inputTokens: 0,
      outputTokens: 0
    }
    const bothLines = `${JSON.stringify(retainedEvent)}\n${JSON.stringify(reclaimedEvent)}\n`
    writeFileSync(laterOwnerShard, bothLines, 'utf8')

    const worktrees = [
      { repoId: 'r', worktreeId: 'w', path: join(root, 'missing'), displayName: 'w' }
    ]
    const first = await scanQwenUsageFiles(worktrees, [], undefined, [qwenHome])
    expect(first.sessions.reduce((sum, session) => sum + session.totalTokens, 0)).toBe(20)

    writeFileSync(earlierDeferredShard, bothLines, 'utf8')
    const second = await scanQwenUsageFiles(worktrees, first.processedFiles, undefined, [qwenHome])
    expect(second.sessions.reduce((sum, session) => sum + session.totalTokens, 0)).toBe(20)

    writeFileSync(laterOwnerShard, `${JSON.stringify(retainedEvent)}\n`, 'utf8')
    const third = await scanQwenUsageFiles(worktrees, second.processedFiles, undefined, [qwenHome])
    expect(third.sessions.reduce((sum, session) => sum + session.totalTokens, 0)).toBe(20)

    writeFileSync(
      laterOwnerShard,
      `${JSON.stringify(retainedEvent)}\n${JSON.stringify(appendedEvent)}\n`,
      'utf8'
    )
    const fourth = await scanQwenUsageFiles(worktrees, third.processedFiles, undefined, [qwenHome])
    expect(fourth.sessions.reduce((sum, session) => sum + session.totalTokens, 0)).toBe(20)
    expect(
      fourth.processedFiles.find((file) => file.path === earlierDeferredShard)?.ownedEventKeys
    ).toEqual(['reclaimed-event'])
    expect(
      fourth.processedFiles.find((file) => file.path === laterOwnerShard)?.ownedEventKeys ?? []
    ).toContain('retained-event')
  })

  it('reclaims deferred usage when the owning shard is rewritten in place', async () => {
    const qwenHome = join(root, 'qwen-home')
    const usageDir = join(qwenHome, 'usage')
    mkdirSync(usageDir, { recursive: true })
    const ownerShard = join(usageDir, 'token-usage-2025-09.jsonl')
    const deferredShard = join(usageDir, 'token-usage-2025-10.jsonl')
    const retainedEvent = {
      schemaVersion: 1,
      id: 'retained-event',
      sessionId: 'sess-retained',
      timestamp: '2025-09-01T00:00:00.000Z',
      inputTokens: 10,
      outputTokens: 0
    }
    const reclaimedEvent = {
      schemaVersion: 1,
      id: 'reclaimed-event',
      sessionId: 'sess-reclaimed',
      timestamp: '2025-09-01T01:00:00.000Z',
      inputTokens: 10,
      outputTokens: 0
    }
    writeFileSync(
      ownerShard,
      `${JSON.stringify(retainedEvent)}\n${JSON.stringify(reclaimedEvent)}\n`,
      'utf8'
    )
    writeFileSync(
      deferredShard,
      `${JSON.stringify(retainedEvent)}\n${JSON.stringify(reclaimedEvent)}\n`,
      'utf8'
    )

    const worktrees = [
      { repoId: 'r', worktreeId: 'w', path: join(root, 'missing'), displayName: 'w' }
    ]
    const first = await scanQwenUsageFiles(worktrees, [], undefined, [qwenHome])
    expect(first.sessions.reduce((sum, session) => sum + session.totalTokens, 0)).toBe(20)

    writeFileSync(ownerShard, `${JSON.stringify(retainedEvent)}\n`, 'utf8')
    const second = await scanQwenUsageFiles(worktrees, first.processedFiles, undefined, [qwenHome])
    expect(second.sessions.reduce((sum, session) => sum + session.totalTokens, 0)).toBe(20)
    expect(
      second.processedFiles.find((file) => file.path === deferredShard)?.ownedEventKeys
    ).toContain('reclaimed-event')
  })

  it('counts identical idless appends after checkpoint resume', async () => {
    const qwenHome = join(root, 'qwen-home')
    const usageDir = join(qwenHome, 'usage')
    mkdirSync(usageDir, { recursive: true })
    const shard = join(usageDir, 'token-usage-2025-11.jsonl')
    const idlessEvent = {
      schemaVersion: 1,
      sessionId: 'sess-idless',
      timestamp: '2025-11-01T00:00:00.000Z',
      inputTokens: 7,
      outputTokens: 3
    }
    const line = `${JSON.stringify(idlessEvent)}\n`
    writeFileSync(shard, `${line}${' '.repeat(16_384)}\n`, 'utf8')

    const worktrees = [
      { repoId: 'r', worktreeId: 'w', path: join(root, 'missing'), displayName: 'w' }
    ]
    const first = await scanQwenUsageFiles(worktrees, [], undefined, [qwenHome])
    expect(first.sessions[0]?.eventCount).toBe(1)

    appendFileSync(shard, line)
    const second = await scanQwenUsageFiles(worktrees, first.processedFiles, undefined, [qwenHome])
    expect(second.sessions[0]?.eventCount).toBe(2)
    expect(second.sessions[0]?.totalTokens).toBe(20)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps the previous projection when a changed shard becomes unreadable',
    async () => {
      const qwenHome = join(root, 'qwen-home')
      const usageDir = join(qwenHome, 'usage')
      mkdirSync(usageDir, { recursive: true })
      const shard = join(usageDir, 'token-usage-2025-03.jsonl')
      writeFileSync(
        shard,
        `${JSON.stringify({
          schemaVersion: 1,
          id: 'keep-1',
          sessionId: 'sess-keep',
          timestamp: '2025-03-01T00:00:00.000Z',
          inputTokens: 100,
          outputTokens: 10
        })}\n`,
        'utf8'
      )

      const worktrees = [
        { repoId: 'r', worktreeId: 'w', path: join(root, 'missing'), displayName: 'w' }
      ]
      const first = await scanQwenUsageFiles(worktrees, [], undefined, [qwenHome])
      expect(first.sessions[0]?.totalTokens).toBe(110)

      appendFileSync(
        shard,
        `${JSON.stringify({
          schemaVersion: 1,
          id: 'keep-2',
          sessionId: 'sess-keep',
          timestamp: '2025-03-01T01:00:00.000Z',
          inputTokens: 5,
          outputTokens: 1
        })}\n`
      )
      chmodSync(shard, 0o000)
      try {
        const second = await scanQwenUsageFiles(worktrees, first.processedFiles, undefined, [
          qwenHome
        ])
        // Failed reparse must not wipe the prior 110-token projection.
        expect(second.sessions[0]?.totalTokens).toBe(110)
        expect(second.processedFiles).toHaveLength(1)
      } finally {
        chmodSync(shard, 0o644)
      }
    }
  )
})
