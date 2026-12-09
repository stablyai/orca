import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { expect, it } from 'vitest'
import type { CodexSessionIndexHealOptions } from '../index/codex-session-index-heal'
import { runCodexSessionBackfillAndHealPass } from './codex-session-backfill'

it('heals moved legacy targets in both Codex homes while retaining the old files', async ({
  onTestFinished
}) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-legacy-audit-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const managedSessionsRoot = join(root, 'managed', 'sessions')
  const stateDir = join(root, 'state')
  const markerPath = join(stateDir, 'backfill-complete.json')
  const entries = ['000000000001', '000000000002'].map((suffix, index) => {
    const id = `0199a1b2-c3d4-7e5f-8a9b-${suffix}`
    const rollout = join('2026', '01', '01', `rollout-2026-01-01T10-00-00-${id}.jsonl`)
    const systemSessionsRoot = join(root, `codex-${index}`, 'sessions')
    const source = join(managedSessionsRoot, rollout)
    const target = join(systemSessionsRoot, index === 0 ? rollout : `${rollout}.zst`)
    mkdirSync(dirname(source), { recursive: true })
    mkdirSync(dirname(target), { recursive: true })
    const metadata = `${JSON.stringify({ type: 'session_meta', payload: { id, source: 'cli' } })}\n`
    writeFileSync(source, metadata)
    if (index === 0) {
      linkSync(source, target)
    } else {
      writeFileSync(target, zstdCompressSync(Buffer.from(metadata)))
    }
    renameSync(source, join(root, `moved-${id}.jsonl`))
    return {
      id,
      systemSessionsRoot,
      audit: { action: index === 0 ? 'hardlink' : 'existing', target }
    }
  })
  const legacyFiles = {
    'audit.jsonl': entries.map(({ audit }) => JSON.stringify(audit)).join('\n'),
    'index-heal-ledger.jsonl': '',
    'index-heal-complete.json': '{}'
  }
  mkdirSync(stateDir)
  for (const [name, contents] of Object.entries(legacyFiles)) {
    writeFileSync(join(stateDir, name), contents)
  }

  const requests: unknown[] = []
  const healOptions: CodexSessionIndexHealOptions = {
    readIndexedThreads: async () => ({ kind: 'missing' }),
    buildInvocation: (_home, timeoutMs) => ({
      command: 'codex',
      args: [],
      cliPath: null,
      timeoutMs
    }),
    runSession: async (_inv, body) =>
      body({
        request: async (method, params) => requests.push([method, params]),
        notify: () => undefined
      })
  }
  for (const { id, systemSessionsRoot } of entries) {
    const paths = { managedSessionsRoot, systemSessionsRoot, markerPath }
    expect(await runCodexSessionBackfillAndHealPass(paths, { healOptions })).toMatchObject({
      healedThreads: 1
    })
    expect(requests.splice(0)).toEqual([['thread/read', { threadId: id }]])
    await runCodexSessionBackfillAndHealPass(paths, { healOptions })
    expect(requests).toEqual([])
    for (const [name, contents] of Object.entries(legacyFiles)) {
      expect(readFileSync(join(stateDir, name), 'utf-8')).toBe(contents)
    }
  }
})
