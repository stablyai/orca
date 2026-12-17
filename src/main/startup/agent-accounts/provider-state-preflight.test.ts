import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startCodexSessionBackfillInBackground } from '../../codex/history/backfill/codex-session-backfill'
import { startCodexSessionIndexHealInBackground } from '../../codex/history/index/codex-session-index-heal'
import { hasProviderState } from './provider-state-preflight'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'provider-preflight-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', root)
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

it('keeps a recovered empty mirror cold until a pane or new migration needs attention', async () => {
  const runtime = join(root, 'codex-runtime-home')
  const history = join(runtime, 'migration-v1-history.json')
  const registry = join(root, 'codex-pane-accounts.json')
  await mkdir(join(runtime, 'home'), { recursive: true })
  await writeFile(registry, '{"version":2,"panes":{}}')
  await writeFile(join(runtime, 'migration-v1.json'), '{"completedAt":1,"migratedHomeCount":0}')
  await writeFile(history, '{}')
  expect(await hasProviderState(root)).toBe(true)
  await writeFile(history, '{"historyImportSettled":true}')
  expect(await hasProviderState(root)).toBe(false)

  await startCodexSessionBackfillInBackground()
  expect(await hasProviderState(root)).toBe(true)
  await startCodexSessionIndexHealInBackground()
  expect(await hasProviderState(root)).toBe(false)

  const retained = join(runtime, 'home', 'history.jsonl')
  await writeFile(retained, '{}')
  expect(await hasProviderState(root)).toBe(true)
  await rm(retained)
  await writeFile(registry, '{"version":2,"panes":{},"legacyWslAttributionUnknown":true}')
  expect(await hasProviderState(root)).toBe(true)
  await rm(registry)
  const marker = join(root, 'codex-session-backfill', 'backfill-complete.json')
  const baseline = JSON.parse(await readFile(marker, 'utf8'))
  await writeFile(marker, JSON.stringify({ ...baseline, pendingScanDates: [['2026', '01', '01']] }))
  expect(await hasProviderState(root)).toBe(true)
  await writeFile(marker, '{')
  expect(await hasProviderState(root)).toBe(true)
})
