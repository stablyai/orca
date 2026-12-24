import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as defaultKeychain from './macos-default-keychain-lock'
import { AntigravityAccountService } from './native-account-service'
import type { AntigravityAccountStore, AntigravityAccountVault } from './native-account-store'
import { credential } from './native-account-test-fixtures'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { withCredentialSwitchLock } from './native-file-credential-lock'
import { antigravityCredentialStageDir, credentialStagePaths } from './native-file-credential-stage'
import { hasCrossProcessAntigravityCredentialSwitch } from './native-file-credential-switch-wait'
import {
  antigravityUsesFileStoreAsync,
  createAntigravityFileCredentialBackend,
  forcesAntigravityFileStore,
  isAntigravityFileStorageHost,
  readAntigravityCredentialFile
} from './native-file-credentials'

const CONFLICT =
  'The native Antigravity credential changed during selection; refresh before retrying.'
const UNSAFE_READ = 'The Antigravity execution-host credential file could not be read safely.'
const STANDALONE = credential('standalone-agy')

type RecoveryWatch = {
  onTempOpen: ((tempPath: string) => void) | null
  onBeforeRename: ((from: string, to: string) => void) | null
  onHeldRename: ((heldPath: string) => Promise<void> | void) | null
  onLink: ((source: string, target: string) => Promise<void> | void) | null
  onDirSync: ((dirPath: string) => void) | null
  modes: number[]
}

const race = vi.hoisted((): RecoveryWatch => ({
  onTempOpen: null,
  onBeforeRename: null,
  onHeldRename: null,
  onLink: null,
  onDirSync: null,
  modes: []
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  return {
    ...actual,
    link: async (
      source: Parameters<typeof actual.link>[0],
      target: Parameters<typeof actual.link>[1]
    ) => {
      if (typeof source === 'string' && typeof target === 'string' && race.onLink) {
        await race.onLink(source, target)
      }
      return actual.link(source, target)
    },
    open: async (
      path: Parameters<typeof actual.open>[0],
      flags: Parameters<typeof actual.open>[1],
      mode?: Parameters<typeof actual.open>[2]
    ) => {
      if (typeof path === 'string' && path.endsWith('.tmp')) {
        race.onTempOpen?.(path)
      }
      const handle = await actual.open(path, flags, mode)
      if (typeof path === 'string' && path.endsWith('.tmp')) {
        race.modes.push((await handle.stat()).mode & 0o777)
      }
      if (typeof path === 'string' && flags === 'r' && race.onDirSync) {
        const originalSync = handle.sync.bind(handle)
        handle.sync = async () => {
          race.onDirSync?.(path)
          return originalSync()
        }
      }
      return handle
    },
    rename: async (
      from: Parameters<typeof actual.rename>[0],
      to: Parameters<typeof actual.rename>[1]
    ) => {
      if (typeof from === 'string' && typeof to === 'string') {
        race.onBeforeRename?.(from, to)
      }
      await actual.rename(from, to)
      if (typeof to === 'string' && to.endsWith('.held')) {
        race.modes.push((await actual.lstat(to)).mode & 0o777)
        await race.onHeldRename?.(to)
      }
    }
  }
})

const dirs: string[] = []

beforeEach(() => {
  race.onTempOpen = null
  race.onBeforeRename = null
  race.onHeldRename = null
  race.onLink = null
  race.onDirSync = null
  race.modes.splice(0)
})

afterEach(() => {
  vi.useRealTimers()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tokenFile(dirMode = 0o755): { dir: string; path: string; stageDir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'agy-token-'))
  chmodSync(dir, dirMode)
  dirs.push(dir)
  const path = join(dir, 'antigravity-oauth-token')
  return { dir, path, stageDir: antigravityCredentialStageDir(path) }
}

function publishStandalone(tokenPath: string): void {
  const staged = `${tokenPath}.agy`
  writeFileSync(staged, STANDALONE, { mode: 0o600 })
  renameSync(staged, tokenPath)
}

function recoveryNames(dir: string, stageDir: string): string[] {
  const top = readdirSync(dir).filter(
    (name) =>
      name.endsWith('.tmp') ||
      name.endsWith('.held') ||
      name.endsWith('.rollback') ||
      name.endsWith('.probe')
  )
  const staged = existsSync(stageDir) ? readdirSync(stageDir) : []
  return [...top, ...staged]
}

function expectStandalonePreserved(
  dir: string,
  stageDir: string,
  tokenPath: string,
  error: unknown
): void {
  expect(readFileSync(tokenPath, 'utf8')).toBe(STANDALONE)
  expect(statSync(tokenPath).mode & 0o777).toBe(0o600)
  expect(error).toEqual(new Error(CONFLICT))
  expect(recoveryNames(dir, stageDir)).toEqual([])
  if (existsSync(stageDir)) {
    expect(statSync(stageDir).mode & 0o777).toBe(0o700)
  }
}

function memoryStore(seed: AntigravityAccountVault): {
  store: AntigravityAccountStore
  vault: () => AntigravityAccountVault
} {
  let current = structuredClone(seed)
  return {
    store: {
      read: async () => structuredClone(current),
      write: async (next) => {
        current = structuredClone(next)
      }
    },
    vault: () => structuredClone(current)
  }
}

describe.skipIf(process.platform === 'win32')('manual Antigravity token-file selection', () => {
  it('preserves a standalone agy login that replaces the token file during a manual switch', async () => {
    const { dir, path, stageDir } = tokenFile()
    const expected = credential('current')
    writeFileSync(path, expected, { mode: 0o600 })
    let seen = 0
    const backend = createAntigravityFileCredentialBackend(path, (contents) => {
      const parsed = parseAntigravityNativeCredential(contents)
      if (contents === expected) {
        seen += 1
        if (seen === 1) {
          publishStandalone(path)
        }
      }
      return parsed
    })

    const error = await backend
      .write(credential('chosen'), expected)
      .catch((reason: unknown) => reason)

    expectStandalonePreserved(dir, stageDir, path, error)
    expect(race.modes).toEqual([0o600, 0o600])
  })

  it('preserves an in-place O_TRUNC standalone agy rewrite on the same inode', async () => {
    const { dir, path, stageDir } = tokenFile()
    const expected = credential('current')
    writeFileSync(path, expected, { mode: 0o600 })
    const backend = createAntigravityFileCredentialBackend(path)
    let standaloneFd: number | null = null
    race.onBeforeRename = (from) => {
      if (from === path && standaloneFd === null) {
        standaloneFd = openSync(path, 'w', 0o600)
      }
    }

    const error = await backend
      .write(credential('chosen'), expected)
      .catch((reason: unknown) => reason)

    expect(standaloneFd).not.toBeNull()
    writeSync(standaloneFd!, STANDALONE)
    closeSync(standaloneFd!)
    expectStandalonePreserved(dir, stageDir, path, error)
  })

  it('preserves a standalone agy login created while a manual switch publishes the first token file', async () => {
    const { dir, path, stageDir } = tokenFile()
    const backend = createAntigravityFileCredentialBackend(path, (contents) => {
      race.onTempOpen = () => {
        race.onTempOpen = null
        publishStandalone(path)
      }
      return parseAntigravityNativeCredential(contents)
    })

    const error = await backend.write(credential('chosen'), null).catch((reason: unknown) => reason)

    expectStandalonePreserved(dir, stageDir, path, error)
    expect(race.modes).toEqual([0o600])
  })

  it('does not select a saved account when a standalone agy login replaces the token file mid-switch', async () => {
    const { dir, path, stageDir } = tokenFile()
    const expected = credential('current')
    writeFileSync(path, expected, { mode: 0o600 })
    const seed: AntigravityAccountVault = {
      selectedAccountId: 'current',
      accounts: [account('current'), account('chosen')]
    }
    const stored = memoryStore(seed)
    let seen = 0
    const backend = createAntigravityFileCredentialBackend(path, (contents) => {
      const parsed = parseAntigravityNativeCredential(contents)
      if (contents === expected) {
        seen += 1
        // reconcile reads the file once before write() reads it again.
        if (seen === 2) {
          publishStandalone(path)
        }
      }
      return parsed
    })
    const service = new AntigravityAccountService(stored.store, backend, () => 1)
    const switched = vi.fn()

    const error = await service.selectAccount('chosen', switched).catch((reason: unknown) => reason)

    expectStandalonePreserved(dir, stageDir, path, error)
    expect(race.modes).toEqual([0o600, 0o600])
    expect(switched.mock.calls).toEqual([])
    expect(stored.vault()).toEqual(seed)
    expect(await service.readCurrentAccount()).toMatchObject({
      selectedAccountId: 'current',
      currentAccount: { subject: 'standalone-agy' }
    })
    expect(await service.listAccounts()).toMatchObject({
      selectedAccountId: 'current',
      currentAccount: { subject: 'standalone-agy' }
    })
  })

  it('does not select a saved account when a standalone agy login appears while the token file was absent', async () => {
    const { dir, path, stageDir } = tokenFile()
    const seed: AntigravityAccountVault = {
      selectedAccountId: null,
      accounts: [account('chosen')]
    }
    const stored = memoryStore(seed)
    const backend = createAntigravityFileCredentialBackend(path, (contents) => {
      race.onTempOpen = () => {
        race.onTempOpen = null
        publishStandalone(path)
      }
      return parseAntigravityNativeCredential(contents)
    })
    const service = new AntigravityAccountService(stored.store, backend, () => 1)
    const switched = vi.fn()

    const error = await service.selectAccount('chosen', switched).catch((reason: unknown) => reason)

    expectStandalonePreserved(dir, stageDir, path, error)
    expect(race.modes).toEqual([0o600])
    expect(switched.mock.calls).toEqual([])
    expect(stored.vault()).toEqual(seed)
    expect(await service.readCurrentAccount()).toMatchObject({
      selectedAccountId: null,
      currentAccount: { subject: 'standalone-agy' }
    })
    expect(await service.listAccounts()).toMatchObject({
      selectedAccountId: null,
      currentAccount: { subject: 'standalone-agy' }
    })
  })

  it('preserves a standalone agy login published after displacing the expected token file and signals pending switch', async () => {
    const { dir, path, stageDir } = tokenFile()
    const expected = credential('current')
    writeFileSync(path, expected, { mode: 0o600 })
    const backend = createAntigravityFileCredentialBackend(path)
    let pendingDuringQuarantine = false
    race.onHeldRename = async () => {
      race.onHeldRename = null
      pendingDuringQuarantine = await hasCrossProcessAntigravityCredentialSwitch(path)
      publishStandalone(path)
    }

    const error = await backend
      .write(credential('chosen'), expected)
      .catch((reason: unknown) => reason)

    expect(pendingDuringQuarantine).toBe(true)
    expect(await hasCrossProcessAntigravityCredentialSwitch(path)).toBe(false)
    expectStandalonePreserved(dir, stageDir, path, error)
    expect(race.modes).toEqual([0o600, 0o600])
  })

  it('publishes manual switches privately inside a 0700 stage dir even when the parent dir is 0755', async () => {
    const { dir, path, stageDir } = tokenFile(0o755)
    const first = credential('current')
    const second = credential('chosen')
    const backend = createAntigravityFileCredentialBackend(path)

    await backend.write(first, null)
    expect(readFileSync(path, 'utf8')).toBe(first)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(statSync(stageDir).mode & 0o777).toBe(0o700)
    expect(recoveryNames(dir, stageDir)).toEqual([])

    await backend.write(second, first)
    expect(readFileSync(path, 'utf8')).toBe(second)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(statSync(stageDir).mode & 0o777).toBe(0o700)
    expect(recoveryNames(dir, stageDir)).toEqual([])
    expect(race.modes).toEqual([0o600, 0o600, 0o600])
  })

  it('fails closed before writing or moving credentials on filesystems without hard links', async () => {
    const { dir, path, stageDir } = tokenFile()
    const backend = createAntigravityFileCredentialBackend(path)
    race.onLink = () => {
      publishStandalone(path)
      throw Object.assign(new Error('links unsupported'), { code: 'EOPNOTSUPP' })
    }

    const createError = await backend
      .write(credential('chosen'), null)
      .catch((reason: unknown) => reason)
    expectStandalonePreserved(dir, stageDir, path, createError)

    let renamed = false
    race.onBeforeRename = (from) => {
      if (from === path) {
        renamed = true
      }
    }
    race.onLink = () => {
      throw Object.assign(new Error('links unsupported'), { code: 'EOPNOTSUPP' })
    }
    const replaceError = await backend
      .write(credential('chosen'), STANDALONE)
      .catch((reason: unknown) => reason)
    expect(renamed).toBe(false)
    expect(readFileSync(path, 'utf8')).toBe(STANDALONE)
    expect(replaceError).toEqual(
      new Error(
        'Antigravity cannot update its credential file safely on a filesystem without hard links.'
      )
    )
    expect(recoveryNames(dir, stageDir)).toEqual([])
  })

  it('retains a private recovery hold on double ENOSPC or directory fsync failure, then recovers it on read', async () => {
    const { dir, path, stageDir } = tokenFile(0o755)
    const expected = credential('current')
    writeFileSync(path, expected, { mode: 0o600 })
    const backend = createAntigravityFileCredentialBackend(path)
    race.onBeforeRename = (_from, to) => {
      if (to === path) {
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
      }
    }

    const error = await backend
      .write(credential('chosen'), expected)
      .catch((reason: unknown) => reason)

    expect(error).toEqual(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))
    expect(existsSync(path)).toBe(false)
    expect(statSync(stageDir).mode & 0o777).toBe(0o700)
    const kept = readdirSync(stageDir)
    const keptHeld = kept.find((name) => name.endsWith('.held'))
    const keptTemp = kept.find((name) => name.endsWith('.tmp'))
    expect(kept).toHaveLength(2)
    expect(keptHeld).toBeDefined()
    expect(keptTemp).toBe(keptHeld!.replace(/\.held$/, '.tmp'))
    expect(readFileSync(join(stageDir, keptHeld!), 'utf8')).toBe(expected)
    expect(statSync(join(stageDir, keptHeld!)).mode & 0o777).toBe(0o600)

    race.onBeforeRename = null
    let failedDirSync = false
    race.onDirSync = (syncDir) => {
      if (syncDir === dir && !failedDirSync) {
        failedDirSync = true
        throw Object.assign(new Error('io error'), { code: 'EIO' })
      }
    }
    await expect(backend.read()).rejects.toThrow(/io error/)
    expect(readFileSync(path, 'utf8')).toBe(expected)
    expect(readdirSync(stageDir).some((name) => name.endsWith('.held'))).toBe(false)
    expect(readdirSync(stageDir).some((name) => name.endsWith('.tmp'))).toBe(true)

    race.onDirSync = null
    expect((await backend.read())?.contents).toBe(expected)
    expect(readFileSync(path, 'utf8')).toBe(expected)
    expect(recoveryNames(dir, stageDir)).toEqual([])
  })

  it('retains a crash hold when the live token is empty/corrupt and keeps ambiguous rollback private off-path after logout', async () => {
    const { dir, path, stageDir } = tokenFile()
    const saved = credential('crashed-switch')
    mkdirSync(stageDir, { mode: 0o700 })
    const heldFile = join(stageDir, 'antigravity-oauth-token.held')
    writeFileSync(heldFile, saved, { mode: 0o600 })
    writeFileSync(path, '', { mode: 0o600 })
    const backend = createAntigravityFileCredentialBackend(path)

    await expect(backend.write(credential('chosen'), saved)).rejects.toThrow(/recovery credential/)
    expect(existsSync(heldFile)).toBe(true)

    unlinkSync(path)
    expect((await backend.read())?.contents).toBe(saved)
    expect(recoveryNames(dir, stageDir)).toEqual([])

    const rollbackFile = join(stageDir, 'antigravity-oauth-token.rollback')
    writeFileSync(rollbackFile, saved, { mode: 0o400 })
    unlinkSync(path)
    await expect(backend.read()).rejects.toThrow(/recovery credential/)
    expect(existsSync(path)).toBe(false)
    expect(statSync(rollbackFile).mode & 0o777).toBe(0o600)

    publishStandalone(path)
    expect((await backend.read())?.contents).toBe(STANDALONE)
    const archiveDir = join(stageDir, 'archive')
    const unconfirmed = join(archiveDir, 'antigravity-oauth-token.unconfirmed')
    expect(statSync(archiveDir).mode & 0o777).toBe(0o700)
    expect(readFileSync(unconfirmed, 'utf8')).toBe(saved)
    expect(statSync(unconfirmed).mode & 0o777).toBe(0o600)
  })

  it('serializes concurrent stale-lock reclaim and preserves foreign or fresh-empty lock entries', async () => {
    const { path, stageDir } = tokenFile()
    mkdirSync(stageDir, { mode: 0o700 })
    const paths = credentialStagePaths(path)

    // A fresh empty lock directory is treated as held and never overwritten.
    mkdirSync(paths.lockPath, { mode: 0o700 })
    await expect(
      withCredentialSwitchLock(paths, async () => {}, { maxAttempts: 0 })
    ).rejects.toMatchObject({ code: 'ELOCKED' })

    // A foreign non-empty lease file is rejected rather than deleted.
    const foreignLease = join(paths.lockPath, 'deadbeef0000111122223333.lease')
    writeFileSync(foreignLease, 'not-a-lease', { mode: 0o600 })
    const staleMtimeSec = 1
    utimesSync(foreignLease, staleMtimeSec, staleMtimeSec)
    utimesSync(paths.lockPath, staleMtimeSec, staleMtimeSec)
    await expect(
      withCredentialSwitchLock(paths, async () => {}, { maxAttempts: 0 })
    ).rejects.toThrow(/private credential staging directory/)
    expect(readFileSync(foreignLease, 'utf8')).toBe('not-a-lease')

    // A valid empty 24-hex stale lease is reclaimed cleanly by at most one contender at a time.
    writeFileSync(foreignLease, '', { mode: 0o600 })
    utimesSync(foreignLease, staleMtimeSec, staleMtimeSec)
    utimesSync(paths.lockPath, staleMtimeSec, staleMtimeSec)
    let active = 0
    let maxActive = 0
    let completed = 0
    await Promise.all(
      Array.from({ length: 4 }, () =>
        withCredentialSwitchLock(paths, async () => {
          active += 1
          maxActive = Math.max(maxActive, active)
          await Promise.resolve()
          completed += 1
          active -= 1
        })
      )
    )

    expect(maxActive).toBe(1)
    expect(completed).toBe(4)
    expect(existsSync(paths.lockPath)).toBe(false)
  })

  it('tightens an owned 0775 parent on Linux/WSL and rejects world-writable or non-0700 stage dirs', async () => {
    const { dir, path, stageDir } = tokenFile(0o775)
    const backend = createAntigravityFileCredentialBackend(path)
    const first = credential('current')

    await backend.write(first, null)
    expect(statSync(dir).mode & 0o777).toBe(0o755)
    expect(statSync(stageDir).mode & 0o777).toBe(0o700)

    chmodSync(stageDir, 0o755)
    await expect(backend.write(credential('chosen'), first)).rejects.toThrow(
      'Antigravity could not prepare a private credential staging directory.'
    )
    expect(statSync(stageDir).mode & 0o777).toBe(0o755)

    chmodSync(stageDir, 0o500)
    await expect(backend.write(credential('chosen'), first)).rejects.toThrow(
      'Antigravity could not prepare a private credential staging directory.'
    )

    chmodSync(stageDir, 0o700)
    chmodSync(dir, 0o1777)
    await expect(backend.write(credential('chosen'), first)).rejects.toThrow(
      'Antigravity could not prepare a private credential staging directory.'
    )
    chmodSync(dir, 0o755)
  })

  it('restores a symlink swapped before quarantine without following it and preserves UTF-8 BOM on reads', async () => {
    const { dir, path, stageDir } = tokenFile()
    const expected = credential('current')
    const decoy = join(dir, 'decoy')
    writeFileSync(decoy, STANDALONE, { mode: 0o600 })
    writeFileSync(path, expected, { mode: 0o600 })
    const backend = createAntigravityFileCredentialBackend(path)
    race.onBeforeRename = (from) => {
      if (from === path) {
        race.onBeforeRename = null
        unlinkSync(path)
        symlinkSync(decoy, path)
      }
    }

    const error = await backend
      .write(credential('chosen'), expected)
      .catch((reason: unknown) => reason)

    expect(error).toEqual(new Error(CONFLICT))
    expect(lstatSync(path).isSymbolicLink()).toBe(true)
    expect(readlinkSync(path)).toBe(decoy)
    expect(recoveryNames(dir, stageDir)).toEqual([])

    unlinkSync(path)
    const bomToken = `\uFEFF${expected}`
    writeFileSync(path, bomToken, { mode: 0o600 })
    expect(await readAntigravityCredentialFile(path)).toBe(bomToken)

    // Swapping in a directory right before quarantine fails atomically with ENOTDIR without displacing it.
    unlinkSync(path)
    writeFileSync(path, expected, { mode: 0o600 })
    race.onBeforeRename = (from) => {
      if (from === path) {
        race.onBeforeRename = null
        unlinkSync(path)
        mkdirSync(path, { mode: 0o700 })
        writeFileSync(join(path, 'keep'), 'user-data', { mode: 0o600 })
      }
    }
    await expect(backend.write(credential('chosen'), expected)).rejects.toThrow(CONFLICT)
    expect(lstatSync(path).isDirectory()).toBe(true)
    expect(readFileSync(join(path, 'keep'), 'utf8')).toBe('user-data')
    expect(recoveryNames(dir, stageDir)).toEqual([])
  })

  it('treats a private empty token file as absent and recovers empty displacement holds', async () => {
    const { dir, path, stageDir } = tokenFile()
    writeFileSync(path, '', { mode: 0o600 })
    const backend = createAntigravityFileCredentialBackend(path)

    expect(await readAntigravityCredentialFile(path)).toBeNull()
    expect(await backend.read()).toBeNull()

    mkdirSync(stageDir, { mode: 0o700 })
    writeFileSync(join(stageDir, 'antigravity-oauth-token.0123abcd.held'), '', { mode: 0o600 })
    writeFileSync(join(stageDir, 'antigravity-oauth-token.0123abcd.tmp'), STANDALONE, {
      mode: 0o600
    })
    expect(await backend.read()).toBeNull()
    expect(readFileSync(path, 'utf8')).toBe('')
    expect(recoveryNames(dir, stageDir)).toEqual([])

    unlinkSync(path)
    writeFileSync(join(stageDir, 'antigravity-oauth-token.4567cdef.held'), '', { mode: 0o600 })
    writeFileSync(join(stageDir, 'antigravity-oauth-token.4567cdef.tmp'), STANDALONE, {
      mode: 0o600
    })
    expect(await backend.read()).toBeNull()
    expect(readFileSync(path, 'utf8')).toBe('')
    expect(recoveryNames(dir, stageDir)).toEqual([])
  })

  it('publishes over only a private empty token file when no login is expected', async () => {
    const next = credential('chosen')
    const publish = (path: string) => createAntigravityFileCredentialBackend(path).write(next, null)

    const empty = tokenFile()
    writeFileSync(empty.path, '', { mode: 0o600 })
    await publish(empty.path)
    expect(readFileSync(empty.path, 'utf8')).toBe(next)
    expect(statSync(empty.path).mode & 0o777).toBe(0o600)
    expect(recoveryNames(empty.dir, empty.stageDir)).toEqual([])

    const shared = tokenFile()
    writeFileSync(shared.path, '')
    chmodSync(shared.path, 0o644)
    await expect(publish(shared.path)).rejects.toThrow(UNSAFE_READ)
    expect(readFileSync(shared.path, 'utf8')).toBe('')
    expect(statSync(shared.path).mode & 0o777).toBe(0o644)
    expect(recoveryNames(shared.dir, shared.stageDir)).toEqual([])

    const linked = tokenFile()
    const decoy = join(linked.dir, 'decoy')
    writeFileSync(decoy, '', { mode: 0o600 })
    symlinkSync(decoy, linked.path)
    await expect(publish(linked.path)).rejects.toThrow(UNSAFE_READ)
    expect(readlinkSync(linked.path)).toBe(decoy)
    expect(readFileSync(decoy, 'utf8')).toBe('')
    expect(recoveryNames(linked.dir, linked.stageDir)).toEqual([])
  })
})

describe('Antigravity credential-store environment detection', () => {
  it('keeps macOS on an unlocked Keychain when SSH_* env vars are set while preserving explicit file-store overrides and Linux/Windows SSH/WSL detection', async () => {
    const sshEnv = {
      SSH_CLIENT: '192.0.2.10 54321 22',
      SSH_CONNECTION: '192.0.2.10 54321 192.0.2.20 22',
      SSH_TTY: '/dev/ttys001'
    }

    expect(forcesAntigravityFileStore(sshEnv, 'darwin')).toBe(false)
    expect(isAntigravityFileStorageHost(sshEnv, 'darwin')).toBe(false)
    const locked = vi.spyOn(defaultKeychain, 'isDefaultMacOSKeychainLocked')
    locked.mockResolvedValue(false)
    expect(await antigravityUsesFileStoreAsync(sshEnv, 'darwin')).toBe(false)
    locked.mockResolvedValue(true)
    expect(await antigravityUsesFileStoreAsync(sshEnv, 'darwin')).toBe(true)
    expect(await antigravityUsesFileStoreAsync({}, 'darwin')).toBe(false)
    expect(
      forcesAntigravityFileStore({ ...sshEnv, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '0' }, 'darwin')
    ).toBe(false)
    expect(forcesAntigravityFileStore({ AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' }, 'darwin')).toBe(
      true
    )
    expect(forcesAntigravityFileStore({ AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'TrUe' }, 'darwin')).toBe(
      true
    )

    expect(forcesAntigravityFileStore({ SSH_CLIENT: '192.0.2.10 54321 22' }, 'linux')).toBe(true)
    expect(
      forcesAntigravityFileStore({ SSH_CONNECTION: '192.0.2.10 54321 192.0.2.20 22' }, 'linux')
    ).toBe(true)
    expect(forcesAntigravityFileStore({ SSH_TTY: '/dev/pts/0' }, 'linux')).toBe(true)
    expect(forcesAntigravityFileStore({ WSL_DISTRO_NAME: 'Ubuntu' }, 'linux')).toBe(true)
    expect(forcesAntigravityFileStore({ WSL_INTEROP: '/run/WSL/1_interop' }, 'linux')).toBe(true)
    expect(
      forcesAntigravityFileStore({ ssh_connection: '192.0.2.10 54321 192.0.2.20 22' }, 'win32')
    ).toBe(true)
    expect(forcesAntigravityFileStore({ agy_cli_force_file_token_storage: 'true' }, 'win32')).toBe(
      true
    )
  })
})

function account(subject: string) {
  return {
    id: subject,
    email: `${subject}@example.invalid`,
    subject,
    authMethod: 'consumer',
    credentials: credential(subject),
    createdAt: 1,
    updatedAt: 1
  }
}
