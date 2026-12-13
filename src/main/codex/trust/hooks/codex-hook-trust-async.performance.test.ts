// Perf contract (STA-21907): async main-process Codex hook trust reads and memo writes must perform
// zero synchronous node:fs calls on the main thread at N and 10N calls.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const syncFsCalls = vi.hoisted(() => ({ count: 0 }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const realpathSync = Object.assign(
    (...args: Parameters<typeof actual.realpathSync>) => {
      syncFsCalls.count += 1
      return actual.realpathSync(...args)
    },
    {
      native: (...args: Parameters<typeof actual.realpathSync.native>) => {
        syncFsCalls.count += 1
        return actual.realpathSync.native(...args)
      }
    }
  )
  return {
    ...actual,
    existsSync: (...args: Parameters<typeof actual.existsSync>) => {
      syncFsCalls.count += 1
      return actual.existsSync(...args)
    },
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      syncFsCalls.count += 1
      return actual.readFileSync(...args)
    },
    realpathSync,
    statSync: (...args: Parameters<typeof actual.statSync>) => {
      syncFsCalls.count += 1
      return actual.statSync(...args)
    },
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      syncFsCalls.count += 1
      return actual.writeFileSync(...args)
    }
  }
})

import {
  _internals as lookupInternals,
  readEveryKnownCodexHookHashesAsync
} from './codex-hook-hash-lookup'
import { memoizeCodexHookAnswerAsync } from './codex-hook-trust-memo'
import { getManagedCodexHookHome, readStopgapOrcaHashesAsync } from './codex-hook-orca-approvals'

describe('Codex hook trust async main-thread perf contract', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-codex-trust-perf-'))
    const home = join(root, 'home')
    const userData = join(root, 'user-data')
    await Promise.all([mkdir(home, { recursive: true }), mkdir(userData, { recursive: true })])
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('ORCA_USER_DATA_PATH', userData)
    lookupInternals.resetForTesting()
    syncFsCalls.count = 0
  })

  afterEach(async () => {
    lookupInternals.resetForTesting()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  it.each([10, 100])(
    'performs zero sync fs calls across %i async trust reads and memo updates',
    async (iterations) => {
      const runtimeHome = join(root, `managed-${iterations}`)
      await mkdir(runtimeHome, { recursive: true })
      await writeFile(join(runtimeHome, 'config.toml'), 'model = "gpt-5"\n', 'utf-8')
      await writeFile(join(runtimeHome, 'hooks.json'), JSON.stringify({ hooks: {} }), 'utf-8')
      const home = getManagedCodexHookHome(runtimeHome)
      const command = '/tmp/orca-codex-hook.sh'

      syncFsCalls.count = 0
      for (let i = 0; i < iterations; i += 1) {
        await memoizeCodexHookAnswerAsync(`/bin/codex-${i % 4}`, `fp-${i % 4}`, command, {
          kind: 'hashes',
          codexVersion: `codex-cli 0.172.${i % 4}`,
          hashes: { session_start: `hash-${i % 4}` }
        })
        await readEveryKnownCodexHookHashesAsync()
        await readStopgapOrcaHashesAsync(home, command)
      }

      expect(syncFsCalls.count).toBe(0)
    }
  )
})
