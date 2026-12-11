import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  hasCodexSqliteHomeConfig,
  readCodexConfiguredSqliteHome
} from '../../codex/configuration/toml/config-toml-shared-sqlite-home'
import SyncDatabase from '../../sqlite/sync-database'
import { readCodexStateThreadInfo } from './codex-state-thread-info'

let root: string
beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), 'orca-codex-state-info-'))
})
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('Codex state DB reader & sqlite_home config primitives', () => {
  it('reads rollout_path and recursive spawned descendants (including orphaned edges and source JSON)', () => {
    const dbPath = join(root, 'state_5.sqlite')
    expect(readCodexStateThreadInfo(dbPath, 'parent')).toEqual({
      ok: true,
      rolloutPath: null,
      children: []
    })

    const db = new SyncDatabase(dbPath)
    db.exec(`
      CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, source TEXT);
      CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT PRIMARY KEY);
      INSERT INTO threads VALUES
        ('parent', '/rollouts/parent.jsonl', ''),
        ('child-1', '/rollouts/c1.jsonl', ''),
        ('grandchild-1', '/rollouts/gc1.jsonl', ''),
        ('bad-json', '/rollouts/bad.jsonl', '{not-json'),
        ('source-child', '/rollouts/sc.jsonl', '{"subagent":{"thread_spawn":{"parent_thread_id":"PARENT"}}}'),
        ('source-grandchild', '/rollouts/sgc.jsonl', '{"subagent":{"thread_spawn":{"parent_thread_id":"source-child"}}}');
      INSERT INTO thread_spawn_edges VALUES
        ('parent', 'child-1'),
        ('child-1', 'grandchild-1'),
        ('parent', 'orphan-deleted-child');
    `)
    db.close()

    const info = readCodexStateThreadInfo(dbPath, 'parent')
    expect(info.ok).toBe(true)
    if (info.ok) {
      expect(info.rolloutPath).toBe('/rollouts/parent.jsonl')
      expect([...info.children].sort((a, b) => a.id.localeCompare(b.id))).toEqual([
        { id: 'child-1', rolloutPath: '/rollouts/c1.jsonl' },
        { id: 'grandchild-1', rolloutPath: '/rollouts/gc1.jsonl' },
        { id: 'orphan-deleted-child', rolloutPath: null },
        { id: 'source-child', rolloutPath: '/rollouts/sc.jsonl' },
        { id: 'source-grandchild', rolloutPath: '/rollouts/sgc.jsonl' }
      ])
    }
  })

  it('matches mixed-case thread IDs across threads, thread_spawn_edges, and source JSON', () => {
    const dbPath = join(root, 'state_5.sqlite')
    const db = new SyncDatabase(dbPath)
    db.exec(`
      CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, source TEXT);
      CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT PRIMARY KEY);
      INSERT INTO threads VALUES
        ('PARENT-ROOT', '/rollouts/parent.jsonl', ''),
        ('Edge-Child', '/rollouts/ec.jsonl', ''),
        ('Edge-Grandchild', '/rollouts/egc.jsonl', ''),
        ('Source-Child', '/rollouts/sc.jsonl', '{"subagent":{"thread_spawn":{"parent_thread_id":"PARENT-ROOT"}}}'),
        ('source-grandchild', '/rollouts/sgc.jsonl', '{"subagent":{"thread_spawn":{"parent_thread_id":"SOURCE-CHILD"}}}');
      INSERT INTO thread_spawn_edges VALUES
        ('PARENT-ROOT', 'Edge-Child'),
        ('edge-child', 'Edge-Grandchild');
    `)
    db.close()

    for (const queryId of ['parent-root', 'PARENT-ROOT', 'Parent-Root']) {
      const info = readCodexStateThreadInfo(dbPath, queryId)
      expect(info.ok).toBe(true)
      if (info.ok) {
        expect(info.rolloutPath).toBe('/rollouts/parent.jsonl')
        expect([...info.children].sort((a, b) => a.id.localeCompare(b.id))).toEqual([
          { id: 'edge-child', rolloutPath: '/rollouts/ec.jsonl' },
          { id: 'edge-grandchild', rolloutPath: '/rollouts/egc.jsonl' },
          { id: 'source-child', rolloutPath: '/rollouts/sc.jsonl' },
          { id: 'source-grandchild', rolloutPath: '/rollouts/sgc.jsonl' }
        ])
      }
    }
  })

  it('detects unparsable top-level sqlite_home directives while ignoring comments and nested tables', () => {
    expect(hasCodexSqliteHomeConfig('# sqlite_home = "/ignored"\nmodel = "gpt-5"\n')).toBe(false)
    expect(hasCodexSqliteHomeConfig('[profiles.work]\nsqlite_home = "/work/db"\n')).toBe(false)
    const multiline = 'sqlite_home = """\n/custom/db\n"""\n'
    expect(readCodexConfiguredSqliteHome(multiline)).toBeNull()
    expect(hasCodexSqliteHomeConfig(multiline)).toBe(true)
    const escaped = '"\\u0073qlite_home" = "/escaped/db"\n'
    expect(hasCodexSqliteHomeConfig(escaped)).toBe(true)
    expect(readCodexConfiguredSqliteHome(escaped)).toBe('/escaped/db')
  })
})
