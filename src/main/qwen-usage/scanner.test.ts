import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  appendFileSync,
  chmodSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resetQwenSessionCwdIndexCacheForTests } from './qwen-session-cwd-index'
import { parseQwenTokenUsageLine } from './qwen-token-usage-parser'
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
          localDate: '2025-06-15',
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
          localDate: '2025-06-15',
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

  it('counts identical idless rows as separate calls after an append', async () => {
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
    writeFileSync(shard, line, 'utf8')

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

  describe('incremental invariants', () => {
    const worktreesFor = (paths: Record<string, string> = {}) =>
      Object.entries(paths).map(([worktreeId, path]) => ({
        repoId: 'r',
        worktreeId,
        path,
        displayName: worktreeId
      }))
    const row = (id: string, inputTokens: number, sessionId = 'sess'): string =>
      `${JSON.stringify({
        schemaVersion: 1,
        id,
        sessionId,
        timestamp: '2025-09-01T00:00:00.000Z',
        localDate: '2025-09-01',
        inputTokens,
        outputTokens: 0
      })}\n`
    const total = (result: Awaited<ReturnType<typeof scanQwenUsageFiles>>): number =>
      result.sessions.reduce((sum, session) => sum + session.totalTokens, 0)
    let usageDir: string
    let qwenHome: string
    const shardPath = (month: string): string => join(usageDir, `token-usage-2025-${month}.jsonl`)
    const scan = (
      previous: Awaited<ReturnType<typeof scanQwenUsageFiles>> | null,
      worktrees = worktreesFor(),
      onFilesScanned?: (count: number) => void
    ) => scanQwenUsageFiles(worktrees, previous?.processedFiles ?? [], onFilesScanned, [qwenHome])

    beforeEach(() => {
      qwenHome = join(root, 'qwen-home')
      usageDir = join(qwenHome, 'usage')
      mkdirSync(usageDir, { recursive: true })
    })

    it('reattributes the whole shard when a known session moves to another cwd', async () => {
      const worktreeA = join(root, 'wt-a')
      const worktreeB = join(root, 'wt-b')
      mkdirSync(worktreeA, { recursive: true })
      mkdirSync(worktreeB, { recursive: true })
      const worktrees = worktreesFor({ a: worktreeA, b: worktreeB })
      writeFileSync(
        join(qwenHome, 'usage_record.jsonl'),
        `${JSON.stringify({ sessionId: 'sess', project: worktreeA })}\n`
      )
      writeFileSync(shardPath('09'), row('e1', 10))
      const first = await scan(null, worktrees)
      expect(first.sessions[0]?.primaryWorktreeId).toBe('a')

      mkdirSync(join(qwenHome, 'projects', 'p', 'chats'), { recursive: true })
      writeFileSync(
        join(qwenHome, 'projects', 'p', 'chats', 'sess.jsonl'),
        `${JSON.stringify({ cwd: worktreeB })}\n`
      )
      appendFileSync(shardPath('09'), row('e2', 5))
      const second = await scan(first, worktrees)

      expect(second.sessions[0]).toMatchObject({ primaryWorktreeId: 'b', totalTokens: 15 })
      expect(second.sessions[0]?.locationBreakdown.map((entry) => entry.worktreeId)).toEqual(['b'])
    })

    it('detects a same-size replacement that preserved the mtime', async () => {
      // Whole-second mtime so the copy below preserves it exactly.
      const mtime = 1_750_000_000
      writeFileSync(shardPath('09'), row('old', 11))
      utimesSync(shardPath('09'), mtime, mtime)
      const first = await scan(null)

      const replacement = join(root, 'replacement.jsonl')
      writeFileSync(replacement, row('new', 22))
      utimesSync(replacement, mtime, mtime)
      renameSync(replacement, shardPath('09'))
      expect(statSync(shardPath('09'))).toMatchObject({
        size: first.processedFiles[0]?.size,
        mtimeMs: first.processedFiles[0]?.mtimeMs
      })

      expect(total(await scan(first))).toBe(22)
    })

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'matches a cold scan of the same bytes after every change',
      async () => {
        const wholeSecond = 1_750_000_000
        let warm = await scan(null)
        const expectWarmMatchesCold = async (expectedTotal: number) => {
          resetQwenSessionCwdIndexCacheForTests()
          const cold = await scan(null)
          expect([warm.sessions, warm.dailyAggregates]).toEqual([
            cold.sessions,
            cold.dailyAggregates
          ])
          expect(total(warm)).toBe(expectedTotal)
        }
        const step = async (change: () => void, expectedTotal: number) => {
          change()
          warm = await scan(warm)
          await expectWarmMatchesCold(expectedTotal)
        }

        // One stable id with a different payload per shard: the first shard in path order counts it.
        await step(() => {
          writeFileSync(shardPath('10'), `${row('x', 30)}${row('own', 5)}`)
          utimesSync(shardPath('10'), wholeSecond, wholeSecond)
        }, 35)
        await step(() => writeFileSync(shardPath('09'), row('x', 10)), 15)
        await step(() => rmSync(shardPath('09')), 35)
        await step(() => writeFileSync(shardPath('11'), row('x', 70)), 35)

        // Same inode, same size, mtime restored: only ctime shows the rewrite.
        await step(() => {
          const fd = openSync(shardPath('10'), 'r+')
          writeSync(fd, `${row('x', 40)}${row('own', 5)}`, 0)
          closeSync(fd)
          utimesSync(shardPath('10'), wholeSecond, wholeSecond)
        }, 45)

        // An unreadable shard keeps its last projection, then catches up once readable.
        writeFileSync(shardPath('11'), `${row('x', 70)}${row('y', 3)}`)
        chmodSync(shardPath('11'), 0o000)
        try {
          warm = await scan(warm)
          expect(total(warm)).toBe(45)
        } finally {
          chmodSync(shardPath('11'), 0o644)
        }
        await step(() => {}, 48)

        // A stable id spelled like a synthesized idless key must not swallow that idless row.
        const idless = {
          schemaVersion: 1,
          sessionId: 'sess',
          timestamp: '2025-09-01T00:00:00.000Z',
          localDate: '2025-09-01',
          inputTokens: 7,
          outputTokens: 0
        }
        const syntheticKey = parseQwenTokenUsageLine(JSON.stringify(idless), new Map())?.eventKey
        await step(
          () =>
            writeFileSync(
              shardPath('12'),
              `${row(`${syntheticKey}#0`, 20)}${JSON.stringify(idless)}\n`
            ),
          75
        )
      }
    )

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'fails the scan instead of guessing when an unreadable shard loses its owner',
      async () => {
        writeFileSync(shardPath('09'), row('shared', 10))
        writeFileSync(shardPath('10'), `${row('shared', 10)}${row('own', 5)}`)
        const first = await scan(null)

        rmSync(shardPath('09'))
        chmodSync(shardPath('10'), 0o000)
        try {
          // Its saved total lacks the shared event; keeping it would drop 10 tokens.
          await expect(scan(first)).rejects.toThrow(/could not be read/)
        } finally {
          chmodSync(shardPath('10'), 0o644)
        }
      }
    )

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'fails the scan instead of omitting an unreadable shard it cannot stand in for',
      async () => {
        const worktreeA = join(root, 'wt-a')
        const worktreeB = join(root, 'wt-b')
        mkdirSync(worktreeA, { recursive: true })
        mkdirSync(worktreeB, { recursive: true })
        const worktrees = worktreesFor({ a: worktreeA, b: worktreeB })
        writeFileSync(
          join(qwenHome, 'usage_record.jsonl'),
          `${JSON.stringify({ sessionId: 'sess', project: worktreeA })}\n`
        )
        writeFileSync(shardPath('09'), row('e1', 10))
        const first = await scan(null, worktrees)
        writeFileSync(shardPath('10'), row('new', 5))
        const lock = (month: string) => chmodSync(shardPath(month), 0o000)
        const unlock = (month: string) => chmodSync(shardPath(month), 0o644)

        // No cached projection to fall back on.
        lock('10')
        try {
          await expect(scan(first, worktrees)).rejects.toThrow(/could not be read/)
        } finally {
          unlock('10')
        }
        rmSync(shardPath('10'))

        // The cached projection uses an attribution that is no longer current.
        lock('09')
        try {
          const markedForReread = first.processedFiles.map((file) => ({ ...file, mtimeMs: -1 }))
          await expect(
            scanQwenUsageFiles(worktrees, markedForReread, undefined, [qwenHome])
          ).rejects.toThrow(/could not be read/)
          mkdirSync(join(qwenHome, 'projects', 'p', 'chats'), { recursive: true })
          writeFileSync(
            join(qwenHome, 'projects', 'p', 'chats', 'sess.jsonl'),
            `${JSON.stringify({ cwd: worktreeB })}\n`
          )
          await expect(scan(first, worktrees)).rejects.toThrow(/could not be read/)
        } finally {
          unlock('09')
        }
      }
    )

    it('rereads only shards whose ownership an append changes', async () => {
      writeFileSync(shardPath('08'), row('a', 1))
      writeFileSync(shardPath('09'), row('b', 2))
      writeFileSync(shardPath('10'), `${row('c', 4)}${row('dup', 8)}`)
      const first = await scan(null)
      expect(total(first)).toBe(15)

      let reads = 0
      const countReads = (count: number) => {
        reads += count
      }
      appendFileSync(shardPath('09'), row('fresh', 16))
      const unrelated = await scan(first, undefined, countReads)
      expect(reads).toBe(1)
      expect(total(unrelated)).toBe(31)
      expect(unrelated.processedFiles[1]?.eventKeys).toEqual(['id:b', 'id:fresh'])

      reads = 0
      appendFileSync(shardPath('09'), row('dup', 8))
      const takeover = await scan(unrelated, undefined, countReads)
      expect(reads).toBe(2)
      expect(total(takeover)).toBe(31)
      expect(takeover.processedFiles[2]?.deferredEventKeys).toEqual(['id:dup'])
    })
  })
})
