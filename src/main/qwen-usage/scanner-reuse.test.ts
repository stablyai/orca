import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import { retainPreviousProjection } from './scanner-reuse'
import { scanQwenUsageFiles } from './scanner'

let root: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-qwen-scanner-reuse-')))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('retainPreviousProjection', () => {
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps reclaimable events when a deferred shard already owns another key',
    async () => {
      const qwenHome = join(root, 'qwen-home')
      const usageDir = join(qwenHome, 'usage')
      mkdirSync(usageDir, { recursive: true })
      const deferredShard = join(usageDir, 'token-usage-2025-09.jsonl')
      const ownerShard = join(usageDir, 'token-usage-2025-10.jsonl')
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
      writeFileSync(ownerShard, bothLines, 'utf8')

      const worktrees = [
        { repoId: 'r', worktreeId: 'w', path: join(root, 'missing'), displayName: 'w' }
      ]
      const scanned = await scanQwenUsageFiles(worktrees, [], undefined, [qwenHome])
      const previous = scanned.processedFiles.find((file) => file.path === ownerShard)
      expect(previous).toBeDefined()
      expect(previous?.ownedEventKeys).toEqual(['retained-event', 'reclaimed-event'])

      writeFileSync(deferredShard, bothLines, 'utf8')
      const eventOwnerByKey = new Map<string, string>([['reclaimed-event', deferredShard]])
      const processedByPath = new Map<string, (typeof scanned.processedFiles)[number]>()
      const cwdBySession = new Map<string, string | null>()
      const resolveWorktree = await createUsageWorktreeResolver(worktrees)

      chmodSync(ownerShard, 0o000)
      try {
        await retainPreviousProjection(
          ownerShard,
          previous!,
          'fingerprint',
          processedByPath,
          eventOwnerByKey,
          { cwdBySession, resolveWorktree }
        )
      } finally {
        chmodSync(ownerShard, 0o644)
      }

      const restored = processedByPath.get(ownerShard)
      expect(restored?.ownedEventKeys).toEqual(['retained-event'])
      expect(restored?.sessions.map((session) => [session.sessionId, session.totalTokens])).toEqual(
        [['sess-retained', 10]]
      )
      expect(restored?.dailyAggregates.map((row) => [row.eventCount, row.totalTokens])).toEqual([
        [1, 10]
      ])
      expect(eventOwnerByKey.get('retained-event')).toBe(ownerShard)
      expect(eventOwnerByKey.get('reclaimed-event')).toBe(deferredShard)
      // Trimmed keys stay reclaimable by a later full reread.
      expect(restored?.hasDeferredClaims).toBe(true)
      expect(restored?.parseCheckpoint).toBeNull()
    }
  )
})

const skipUnreadable = process.platform === 'win32' || process.getuid?.() === 0

function usageLine(id: string, tokens = 10): string {
  return JSON.stringify({
    schemaVersion: 1,
    id,
    sessionId: 'sess-1',
    timestamp: '2025-09-01T00:00:00.000Z',
    inputTokens: tokens,
    outputTokens: 0
  })
}

async function retainWithConflict(options: {
  previousContent: string
  ownerContent: string
  unreadable: boolean
  cwdBySession?: Map<string, string | null>
}): Promise<{ restoredTokens: number | null; dailyTokens: number | null; ownedKeys?: string[] }> {
  const qwenHome = join(root, 'qwen-home')
  const usageDir = join(qwenHome, 'usage')
  mkdirSync(usageDir, { recursive: true })
  const retainedShard = join(usageDir, 'token-usage-2025-09.jsonl')
  const ownerShard = join(usageDir, 'token-usage-2025-10.jsonl')
  const worktreePath = join(root, 'wt')
  mkdirSync(worktreePath, { recursive: true })
  const worktrees = [{ repoId: 'r', worktreeId: 'w', path: worktreePath, displayName: 'w' }]
  writeFileSync(retainedShard, options.previousContent, 'utf8')
  const scanned = await scanQwenUsageFiles(worktrees, [], undefined, [qwenHome])
  const previous = scanned.processedFiles.find((file) => file.path === retainedShard)!
  writeFileSync(ownerShard, options.ownerContent, 'utf8')
  const eventOwnerByKey = new Map([['x', ownerShard]])
  const processedByPath = new Map<string, (typeof scanned.processedFiles)[number]>()
  const resolveWorktree = await createUsageWorktreeResolver(worktrees)
  if (options.unreadable) {
    chmodSync(retainedShard, 0o000)
  }
  try {
    await retainPreviousProjection(
      retainedShard,
      previous,
      'fingerprint',
      processedByPath,
      eventOwnerByKey,
      { cwdBySession: options.cwdBySession ?? new Map(), resolveWorktree }
    )
  } finally {
    chmodSync(retainedShard, 0o644)
  }
  const restored = processedByPath.get(retainedShard)
  if (!restored) {
    expect(eventOwnerByKey.get('y')).toBeUndefined()
    return { restoredTokens: null, dailyTokens: null }
  }
  return {
    restoredTokens: restored.sessions.reduce((sum, session) => sum + session.totalTokens, 0),
    dailyTokens: restored.dailyAggregates.reduce((sum, row) => sum + row.totalTokens, 0),
    ownedKeys: restored.ownedEventKeys
  }
}

describe('retainPreviousProjection conflict trimming', () => {
  it.skipIf(skipUnreadable)(
    'subtracts a peer stable id once even if the peer repeats it',
    async () => {
      const result = await retainWithConflict({
        previousContent: `${usageLine('x')}\n${usageLine('y')}\n${usageLine('z')}\n`,
        ownerContent: `${usageLine('x')}\n${usageLine('x')}\n`,
        unreadable: true
      })
      expect(result).toEqual({ restoredTokens: 20, dailyTokens: 20, ownedKeys: ['y', 'z'] })
    }
  )

  it.skipIf(skipUnreadable)(
    'skips restore when the peer reread no longer has the key',
    async () => {
      const result = await retainWithConflict({
        previousContent: `${usageLine('x')}\n${usageLine('y')}\n`,
        ownerContent: `${usageLine('other')}\n`,
        unreadable: true
      })
      expect(result.restoredTokens).toBeNull()
    }
  )

  it.skipIf(skipUnreadable)(
    'skips restore when the saved rows used older attribution',
    async () => {
      const result = await retainWithConflict({
        previousContent: `${usageLine('x')}\n${usageLine('y')}\n`,
        ownerContent: `${usageLine('x')}\n`,
        unreadable: true,
        cwdBySession: new Map([['sess-1', join(root, 'wt')]])
      })
      expect(result.restoredTokens).toBeNull()
    }
  )

  it('rebuilds from an unterminated valid tail like the normal parser', async () => {
    const result = await retainWithConflict({
      previousContent: `${usageLine('x')}\n${usageLine('y')}`,
      ownerContent: `${usageLine('x')}\n`,
      unreadable: false
    })
    expect(result).toEqual({ restoredTokens: 10, dailyTokens: 10, ownedKeys: ['y'] })
  })
})
