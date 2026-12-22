import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  resolveHistoryPassTarget,
  resolveHistoryStoreState
} from '../shared-store/codex-history-store-state'
import { CodexHistoryImportRunner } from './codex-history-import-runner'

it('discards staged history when the selected alias changes in the publish queue', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-import-retarget-'))
  try {
    const first = join(root, 'first')
    const next = join(root, 'next')
    const alias = join(root, 'selected')
    const source = join(root, 'source')
    const name = 'rollout-2026-11-18T10-00-00-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51.jsonl'
    for (const home of [first, next, source]) {
      mkdirSync(join(home, 'archived_sessions'), { recursive: true })
    }
    writeFileSync(join(source, 'archived_sessions', name), 'private history')
    symlinkSync(first, alias, 'junction')
    vi.stubEnv('CODEX_HOME', alias)
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'data'))
    const runner = new CodexHistoryImportRunner({
      publish: (job) => {
        if (realpathSync(alias) === realpathSync(first)) {
          rmSync(alias)
          symlinkSync(next, alias, 'junction')
        }
        return job()
      },
      waitForLaunches: async () => {},
      requestIndexHeal: () => {}
    })
    const run = () => runner.importHistory(() => ({ codexSessionSourceHome: { host: source } }))
    await run()
    expect(readdirSync(join(first, 'archived_sessions'))).toEqual([])
    expect(readdirSync((await resolveHistoryStoreState(first)).indexPendingDir)).toEqual([])
    await run()
    expect(readFileSync(join(next, 'archived_sessions', name), 'utf8')).toBe('private history')
  } finally {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  }
})

it('imports into each home once and preserves deletions when returning to a home', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-import-home-'))
  try {
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'data'))
    const source = join(root, 'source')
    const first = join(root, 'first')
    const second = join(root, 'second')
    const name = 'rollout-2026-11-18T10-00-00-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51.jsonl'
    const file = (home: string) => join(home, 'archived_sessions', name)
    mkdirSync(join(source, 'archived_sessions'), { recursive: true })
    writeFileSync(file(source), 'history\n')
    const runner = new CodexHistoryImportRunner({
      publish: (job) => job(),
      waitForLaunches: async () => {},
      requestIndexHeal: () => {}
    })
    const run = (home: string, settingChanged = false) => {
      vi.stubEnv('CODEX_HOME', home)
      return runner.importHistory(() => ({ codexSessionSourceHome: { host: source } }), {
        settingChanged
      })
    }
    await run(first)
    rmSync(file(first))
    await run(second)
    expect(readFileSync(file(second), 'utf8')).toBe('history\n')
    utimesSync(join(source, 'archived_sessions'), 1, 1)
    const alias = join(root, 'alias')
    symlinkSync(first, alias, process.platform === 'win32' ? 'junction' : 'dir')
    expect(await resolveHistoryStoreState(alias)).toEqual(await resolveHistoryStoreState(first))
    await run(alias, true)
    expect(existsSync(file(first))).toBe(false)
    await run(first, true)
    expect(existsSync(file(first))).toBe(false)
  } finally {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  }
})

it('keeps the pending directory paired with its original store after a symlink retarget', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-history-alias-'))
  try {
    const first = join(root, 'first')
    const second = join(root, 'second')
    const alias = join(root, 'alias')
    mkdirSync(first)
    mkdirSync(second)
    symlinkSync(first, alias, 'junction')
    const target = await resolveHistoryPassTarget(join(root, 'account'), alias, true)
    rmSync(alias)
    symlinkSync(second, alias, 'junction')
    expect(target.storeHome).toBe(realpathSync(first))
    expect(target.indexPendingDir).not.toBe((await resolveHistoryStoreState(alias)).indexPendingDir)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
