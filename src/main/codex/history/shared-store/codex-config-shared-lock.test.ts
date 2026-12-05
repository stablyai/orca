import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexConfigMirror } from '../../../codex-accounts/managed-homes/codex-config-mirror'
import { runExclusivelyForCodexTrustConfig } from '../../trust/toml/codex-trust-config-mutation-queue'
import { writeSharedSqliteHome } from './codex-account-sqlite-home-config'

const renameHook = vi.hoisted(
  (): { onRename: ((source: string, target: string) => Promise<void>) | undefined } => ({
    onRename: undefined
  })
)

async function flushAsyncTurns(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    rename: async (
      source: Parameters<typeof actual.rename>[0],
      target: Parameters<typeof actual.rename>[1]
    ) => {
      if (renameHook.onRename) {
        await renameHook.onRename(String(source), String(target))
      }
      return actual.rename(source, target)
    }
  }
})

describe('shared config.toml mutation lock', () => {
  const roots: string[] = []

  function makeRoot(): string {
    const root = mkdtempSync(join(tmpdir(), 'orca-codex-shared-lock-'))
    roots.push(root)
    return root
  }

  afterEach(() => {
    renameHook.onRename = undefined
    while (roots.length > 0) {
      rmSync(roots.pop()!, { recursive: true, force: true })
    }
  })

  it('serializes writeSharedSqliteHome and CodexConfigMirror on the same managed config.toml', async () => {
    const root = makeRoot()
    const managedHome = join(root, 'managed')
    const systemHome = join(root, 'system')
    const sqliteHome = join(root, 'sqlite-store')
    mkdirSync(managedHome, { recursive: true })
    mkdirSync(systemHome, { recursive: true })
    mkdirSync(sqliteHome, { recursive: true })
    const runtimeConfigPath = join(managedHome, 'config.toml')
    const systemConfigPath = join(systemHome, 'config.toml')
    writeFileSync(runtimeConfigPath, 'model = "old"\n', 'utf8')
    writeFileSync(systemConfigPath, 'model = "updated-by-mirror"\n', 'utf8')

    const mirror = new CodexConfigMirror(
      {
        getSettings: () => {
          throw new Error('unexpected getSettings call')
        }
      },
      (candidatePath) => candidatePath
    )

    const renamePaused = Promise.withResolvers<void>()
    const allowRename = Promise.withResolvers<void>()
    renameHook.onRename = async (_source, target) => {
      if (target !== runtimeConfigPath) {
        return
      }
      renameHook.onRename = undefined
      renamePaused.resolve()
      await allowRename.promise
    }

    const sqlitePromise = writeSharedSqliteHome(managedHome, sqliteHome)
    await renamePaused.promise

    // Launch the mirror from an independent async context right after sqlite_home's pre-rename
    // check; without a shared lock it runs here and its updated model is overwritten by the rename.
    let mirrorCompletedBeforeRename = false
    const mirrorPromise = mirror
      .safeSyncIntoManagedHome(managedHome, {
        contents: 'model = "updated-by-mirror"\n',
        sourceHomePath: systemHome
      })
      .then(() => {
        mirrorCompletedBeforeRename = true
      })
    await flushAsyncTurns()
    expect(mirrorCompletedBeforeRename).toBe(false)

    allowRename.resolve()
    await Promise.all([sqlitePromise, mirrorPromise])

    const finalConfig = readFileSync(runtimeConfigPath, 'utf8')
    expect(finalConfig).toContain('model = "updated-by-mirror"')
    expect(finalConfig).toContain('sqlite_home =')
  })

  it('blocks CodexConfigMirror and writeSharedSqliteHome while a trust pass holds the config lock', async () => {
    const root = makeRoot()
    const managedHome = join(root, 'managed')
    const systemHome = join(root, 'system')
    const sqliteHome = join(root, 'sqlite-store')
    mkdirSync(managedHome, { recursive: true })
    mkdirSync(systemHome, { recursive: true })
    mkdirSync(sqliteHome, { recursive: true })
    const runtimeConfigPath = join(managedHome, 'config.toml')
    writeFileSync(runtimeConfigPath, 'model = "initial"\n', 'utf8')
    writeFileSync(join(systemHome, 'config.toml'), 'model = "mirrored"\n', 'utf8')

    const mirror = new CodexConfigMirror(
      {
        getSettings: () => {
          throw new Error('unexpected getSettings call')
        }
      },
      (candidatePath) => candidatePath
    )

    const order: string[] = []
    const release = Promise.withResolvers<void>()
    const holder = runExclusivelyForCodexTrustConfig(runtimeConfigPath, async () => {
      order.push('trust-enter')
      await release.promise
      order.push('trust-exit')
    })

    const sqliteWrite = writeSharedSqliteHome(managedHome, sqliteHome).then(() => {
      order.push('sqlite-done')
    })
    const mirrorWrite = mirror
      .safeSyncIntoManagedHome(managedHome, {
        contents: 'model = "mirrored"\n',
        sourceHomePath: systemHome
      })
      .then(() => {
        order.push('mirror-done')
      })

    await flushAsyncTurns()
    expect(order).toEqual(['trust-enter'])

    release.resolve()
    await Promise.all([holder, sqliteWrite, mirrorWrite])

    expect(order).toEqual(['trust-enter', 'trust-exit', 'sqlite-done', 'mirror-done'])
    const finalConfig = readFileSync(runtimeConfigPath, 'utf8')
    expect(finalConfig).toContain('model = "mirrored"')
    expect(finalConfig).toContain('sqlite_home =')
  })
})
