import assert from 'node:assert/strict'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { expect, it } from 'vitest'
import SyncDatabase from '../../../sqlite/sync-database'
import type { CodexSessionIndexHealOptions } from '../index/codex-session-index-heal'
import { writeCodexStateDbBackfillStatus } from '../index/codex-state-db-test-fixture'
import { readCodexStateDbIndexedThreads } from '../index/codex-state-db'
import { runCodexSessionBackfillAndHealPass } from './codex-session-backfill'

it('heals legacy audit targets with moved managed filenames before removing the old files', async ({
  onTestFinished
}) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-legacy-audit-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const codexHome = join(root, 'codex')
  const stateDir = join(root, 'state')
  const paths = {
    managedSessionsRoot: join(root, 'managed', 'sessions'),
    systemSessionsRoot: join(codexHome, 'sessions'),
    markerPath: join(stateDir, 'backfill-complete.json')
  }
  const ids = ['0199a1b2-c3d4-7e5f-8a9b-000000000001', '0199a1b2-c3d4-7e5f-8a9b-000000000002']
  const targets = ids.map((id, index) => {
    const rollout = join('2026', '01', '01', `rollout-2026-01-01T10-00-00-${id}.jsonl`)
    const source = join(paths.managedSessionsRoot, rollout)
    const compressed = index === 1
    const target = join(paths.systemSessionsRoot, compressed ? `${rollout}.zst` : rollout)
    mkdirSync(dirname(source), { recursive: true })
    mkdirSync(dirname(target), { recursive: true })
    const metadata = `${JSON.stringify({ type: 'session_meta', payload: { id, source: 'cli' } })}\n`
    writeFileSync(source, metadata)
    if (compressed) {
      writeFileSync(target, zstdCompressSync(Buffer.from(metadata)))
    } else {
      linkSync(source, target)
    }
    renameSync(source, join(root, `moved-${id}.jsonl`))
    return { id, action: compressed ? 'existing' : 'hardlink', source, target }
  })
  mkdirSync(stateDir)
  const legacyFiles = ['audit.jsonl', 'index-heal-ledger.jsonl', 'index-heal-complete.json'].map(
    (name) => join(stateDir, name)
  )
  writeFileSync(legacyFiles[0], targets.map((record) => JSON.stringify(record)).join('\n'))
  writeFileSync(legacyFiles[1], '')
  writeFileSync(legacyFiles[2], '{}')

  writeCodexStateDbBackfillStatus(codexHome, 'complete')
  const db = new SyncDatabase(join(codexHome, 'state_5.sqlite'))
  try {
    db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL)')
    const healOptions: CodexSessionIndexHealOptions = {
      readIndexedThreads: async (home, ids) => readCodexStateDbIndexedThreads(home, null, ids),
      buildInvocation: (_home, timeoutMs) => ({
        command: 'codex',
        args: [],
        cliPath: null,
        timeoutMs
      }),
      runSession: async () => {
        throw new Error('app-server connection closed')
      }
    }
    const first = await runCodexSessionBackfillAndHealPass(paths, { healOptions })
    expect(first).toMatchObject({ healOutcome: 'aborted' })
    expect(legacyFiles.every(existsSync)).toBe(true)

    healOptions.runSession = async (_inv, body) =>
      body({
        request: async (method, params) => {
          expect(method).toBe('thread/read')
          assert(params && typeof params === 'object' && 'threadId' in params)
          const entry = targets.find(({ id }) => id === params.threadId)
          assert(entry)
          db.prepare('INSERT INTO threads (id, rollout_path) VALUES (?, ?)').run(
            entry.id,
            entry.target
          )
          return {}
        },
        notify: () => undefined
      })
    await runCodexSessionBackfillAndHealPass(paths, { healOptions })
    expect(readCodexStateDbIndexedThreads(codexHome, null, ids)).toMatchObject({ indexedIds: ids })
    expect(legacyFiles.some(existsSync)).toBe(false)
    expect(targets.every(({ target }) => existsSync(target))).toBe(true)
  } finally {
    db.close()
  }
})
