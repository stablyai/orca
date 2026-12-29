import {
  existsSync as exists,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deleteCodexRolloutsPermanently } from './codex-rollout-permanent-delete'
import { createCodexRolloutHistoryReferences } from './codex-rollout-history-references'

const WRITTEN = new Date('2026-01-01T12:00:00.000Z')
const DATED = ['sessions', '2026', '11', '01']
const uuid = (n: number): string => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
const NAMED = (n: number): string => `rollout-2026-11-01T10-00-00-${uuid(n)}.jsonl`

let root: string | undefined

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  if (root) {
    rmSync(root, { recursive: true, force: true })
    root = undefined
  }
})

function write(path: string, contents: string | Buffer): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
  utimesSync(path, WRITTEN, WRITTEN)
  return path
}

function paginatedRollout(cwd: string): string {
  return `${JSON.stringify({
    type: 'session_meta',
    payload: {
      session_id: 's',
      id: 'thread',
      timestamp: WRITTEN.toISOString(),
      cwd,
      originator: 'codex_cli_rs',
      cli_version: '0.172.0',
      history_mode: 'paginated'
    }
  })}\n`
}

function forkRollout(cwd: string, parentId: string): string {
  const record = JSON.parse(paginatedRollout(cwd))
  record.payload.history_base = {
    thread_id: parentId,
    end_ordinal_exclusive: 1,
    end_byte_offset: 10
  }
  return `${JSON.stringify(record)}\n`
}

describe('empty archived Codex rollouts', () => {
  it.each(['another home', 'a restored compressed copy'] as const)(
    'still protects the parent when an empty archived rollout shares its id with a fork in %s',
    async (location) => {
      root = mkdtempSync(join(tmpdir(), 'orca-codex-archive-empty-twin-'))
      vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
      const homes = [join(root, 'codex-a'), join(root, 'codex-b')]
      for (const home of homes) {
        mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
      }
      const parent = write(join(homes[0], ...DATED, NAMED(2901)), paginatedRollout('/gone'))
      const emptyFork = write(join(homes[0], 'archived_sessions', NAMED(2902)), '')
      const fork = forkRollout('/live', uuid(2901))
      const compressed = `${emptyFork}.zst`
      if (location === 'another home') {
        write(join(homes[1], 'archived_sessions', NAMED(2902)), fork)
      } else {
        write(compressed, zstdCompressSync(fork))
      }
      const parentDirReal = realpathSync(dirname(parent))
      let restored = false
      const references = createCodexRolloutHistoryReferences(
        join(root, 'user-data', 'codex-rollout-history-bases.json'),
        undefined,
        {
          onDirectoryListed: (dir) => {
            if (!restored && location !== 'another home' && dir === parentDirReal) {
              restored = true
              renameSync(compressed, join(homes[0], ...DATED, `${NAMED(2902)}.zst`))
            }
          }
        }
      )

      const result = await deleteCodexRolloutsPermanently(
        [{ agent: 'codex', filePath: parent }],
        async () => true,
        async () => ({ homes, protectedRoots: [] }),
        references
      )

      expect(restored).toBe(location !== 'another home')
      expect(result.deleted).toBe(0)
      expect(exists(parent)).toBe(true)
    }
  )
})
