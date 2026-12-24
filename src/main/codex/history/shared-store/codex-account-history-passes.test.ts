import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as stateDb from '../index/codex-state-db-off-main'
import { hasIncompleteHostCodexIndexHeal } from './codex-account-history-index'
import { CodexAccountHistoryPasses } from './codex-account-history-passes'

it('resumes a paused index heal when the next history pass is refused', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-history-pass-'))
  const pending = join(root, 'codex-account-history', 'index-pending')
  const id = '0199a1b2-c3d4-7e5f-8a9b-000000000001'
  const marker = `rollout-2026-01-01T10-00-00-${id}.jsonl`
  const reading = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  vi.stubEnv('ORCA_USER_DATA_PATH', root)
  const lookup = vi
    .spyOn(stateDb, 'readCodexStateDbIndexedThreadsOffMain')
    .mockImplementation(async () => {
      reading.resolve()
      await resume.promise
      return { kind: 'ok', indexedIds: [id] }
    })
  try {
    await mkdir(pending, { recursive: true })
    await writeFile(join(pending, marker), '')
    const passes = new CodexAccountHistoryPasses({ sharedHomes: () => null, wslHomeCount: () => 0 })
    await passes.run(join(root, 'first'), false)
    await reading.promise
    const refusal = new Error('Login changed')
    const pass = passes.run(join(root, 'second'), false, {
      forLaunch: true,
      beforePass: async () => {
        resume.resolve()
        await vi.waitFor(() => expect(hasIncompleteHostCodexIndexHeal(pending)).toBe(true))
        expect(await readdir(pending)).toEqual([marker])
        throw refusal
      }
    })
    await expect(pass).rejects.toBe(refusal)
    await vi.waitFor(async () => expect(await readdir(pending)).toEqual([]))
  } finally {
    resume.resolve()
    lookup.mockRestore()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})
