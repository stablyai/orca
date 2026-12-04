import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const readHook = vi.hoisted(() => ({
  onRead: undefined as ((path: string) => Promise<void>) | undefined
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      if (readHook.onRead) {
        await readHook.onRead(String(args[0]))
      }
      return actual.readFile(...args)
    }
  }
})

import {
  getCodexHookTrustMemoPath,
  memoizeCodexHookAnswerAsync,
  readEveryMemoizedCodexHookHashesAsync
} from './codex-hook-trust-memo'
import { getManagedCodexHookHome, readStopgapOrcaHashesAsync } from './codex-hook-orca-approvals'
import {
  getCodexTrustGrantLedgerPath,
  writeCodexTrustGrantLedgerHome
} from '../grants/codex-trust-grant-ledger'
import { buildCodexManagedHook } from '../../hooks/definitions/codex-hook-definition'
import { computeCodexTrustKey } from '../identity/codex-trust-identity'
import { getCodexHookTrustSignature } from '../../hooks/definitions/codex-hook-identity'
import { upsertHookTrustEntries } from '../toml/config-toml-trust'

describe('async Codex hook trust memo and stopgap reads', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-codex-trust-async-'))
    const home = join(root, 'home')
    await mkdir(home, { recursive: true })
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    await mkdir(join(root, 'user-data'), { recursive: true })
  })

  afterEach(async () => {
    readHook.onRead = undefined
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  it('serializes concurrent memoizeCodexHookAnswerAsync updates so neither answer is lost', async () => {
    const memoPath = getCodexHookTrustMemoPath()
    const command = '/tmp/orca-codex-hook.sh'
    const firstPaused = Promise.withResolvers<void>()
    const allowFirst = Promise.withResolvers<void>()
    let reads = 0
    readHook.onRead = async (path) => {
      if (path !== memoPath) {
        return
      }
      reads += 1
      if (reads === 1) {
        firstPaused.resolve()
        await allowFirst.promise
      }
    }

    const first = memoizeCodexHookAnswerAsync('/bin/codex-a', 'fp-a', command, {
      kind: 'hashes',
      codexVersion: 'codex-cli 0.171.0',
      hashes: { session_start: 'hash-a' }
    })
    await firstPaused.promise

    // Launch a second derivation while the first is mid-read; without serialization both read the
    // empty memo and the slower rename overwrites the other binary's record.
    const second = memoizeCodexHookAnswerAsync('/bin/codex-b', 'fp-b', command, {
      kind: 'hashes',
      codexVersion: 'codex-cli 0.172.0',
      hashes: { session_start: 'hash-b' }
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(reads).toBe(1)

    allowFirst.resolve()
    await Promise.all([first, second])

    const saved = JSON.parse(await readFile(memoPath, 'utf-8')) as {
      versions: Record<string, { hashes?: { session_start?: string } }>
    }
    expect(saved.versions['codex-cli 0.171.0']?.hashes?.session_start).toBe('hash-a')
    expect(saved.versions['codex-cli 0.172.0']?.hashes?.session_start).toBe('hash-b')
    expect(await readEveryMemoizedCodexHookHashesAsync()).toEqual(
      expect.arrayContaining([{ session_start: 'hash-a' }, { session_start: 'hash-b' }])
    )
  })

  it('reads stopgap approvals asynchronously from config.toml, hooks.json, memo, and grant ledger', async () => {
    const runtimeHome = join(root, 'managed-home')
    await mkdir(runtimeHome, { recursive: true })
    const home = getManagedCodexHookHome(runtimeHome)
    const command = '/tmp/orca-codex-hook.sh'
    const hook = buildCodexManagedHook(command, 'SessionStart')
    await writeFile(
      home.hooksJsonPath,
      JSON.stringify({ hooks: { SessionStart: [{ hooks: [hook] }] } })
    )
    const ledgerHash = 'sha256:1111111111111111111111111111111111111111111111111111111111111111'
    const trustEntry = {
      sourcePath: home.keySourcePaths[0],
      eventLabel: 'session_start' as const,
      groupIndex: 0,
      handlerIndex: 0,
      command,
      timeoutSec: hook.timeout,
      statusMessage: hook.statusMessage,
      trustedHash: ledgerHash,
      enabled: true
    }
    upsertHookTrustEntries(home.tomlPath, [trustEntry])
    writeCodexTrustGrantLedgerHome(
      runtimeHome,
      {
        binary: null,
        entries: {
          [computeCodexTrustKey(trustEntry).toLowerCase()]: {
            signature: getCodexHookTrustSignature(trustEntry),
            trustedHash: ledgerHash
          }
        }
      },
      getCodexTrustGrantLedgerPath()
    )

    let completed = false
    const pending = readStopgapOrcaHashesAsync(home, command).then((hashes) => {
      completed = true
      return hashes
    })
    await Promise.resolve()
    expect(completed).toBe(false)
    expect((await pending).session_start).toBe(ledgerHash)
  })
})
