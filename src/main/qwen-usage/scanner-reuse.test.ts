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
      expect(restored?.sessions.reduce((sum, session) => sum + session.totalTokens, 0)).toBe(10)
      expect(eventOwnerByKey.get('retained-event')).toBe(ownerShard)
      expect(eventOwnerByKey.get('reclaimed-event')).toBe(deferredShard)
    }
  )
})
