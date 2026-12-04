import {
  chmodSync,
  closeSync,
  copyFileSync,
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
import { agyCredentialPresence } from './agy-credential-presence'
import { agyDiscoveryHomeArgs } from './agy-discovery-home'
import { copyAgyLoginIntoOrcaHome } from './agy-login-copy'
import { AntigravityAccountService } from './native-account-service'
import type { AntigravityAccountStore, AntigravityAccountVault } from './native-account-store'
import { credential } from './native-account-test-fixtures'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { CREDENTIAL_LOCK_STALE_MS, withCredentialSwitchLock } from './native-file-credential-lock'
import { antigravityCredentialStageDir, credentialStagePaths } from './native-file-credential-stage'
import { hasCrossProcessAntigravityCredentialSwitch } from './native-file-credential-switch-wait'
import {
  createAntigravityFileCredentialBackend,
  readAntigravityCredentialFile
} from './native-file-credentials'

const CONFLICT =
  'The native Antigravity credential changed during selection; refresh before retrying.'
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
    const service = new AntigravityAccountService(
      stored.store,
      backend,
      () => 1,
      async () => {
        throw new Error('offline')
      }
    )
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
    const service = new AntigravityAccountService(
      stored.store,
      backend,
      () => 1,
      async () => {
        throw new Error('offline')
      }
    )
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
    race.onLink = (_source, target) => {
      if (target === path) {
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
    expect(kept).toHaveLength(1)
    expect(kept[0]?.endsWith('.held')).toBe(true)
    expect(readFileSync(join(stageDir, kept[0]!), 'utf8')).toBe(expected)
    expect(statSync(join(stageDir, kept[0]!)).mode & 0o777).toBe(0o600)

    race.onLink = null
    let failedDirSync = false
    race.onDirSync = (syncDir) => {
      if (syncDir === dir && !failedDirSync) {
        failedDirSync = true
        throw Object.assign(new Error('io error'), { code: 'EIO' })
      }
    }
    await expect(backend.read()).rejects.toThrow(/io error/)
    expect(readdirSync(stageDir).some((name) => name.endsWith('.rollback'))).toBe(true)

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

  it('keeps displaced credentials auto-recoverable across a crash before link and heals reads, launches, discovery, and presence', async () => {
    const { dir, path, stageDir } = tokenFile()
    const expected = credential('current')
    const chosen = credential('chosen')
    writeFileSync(path, expected, { mode: 0o600 })
    const backend = createAntigravityFileCredentialBackend(path)

    const snapshotDir = mkdtempSync(join(tmpdir(), 'agy-crash-snap-'))
    dirs.push(snapshotDir)
    let sawPreLinkSnapshot = false
    const syncOrderAfterLink: string[] = []
    race.onLink = (_source, target) => {
      if (target !== path || sawPreLinkSnapshot) {
        return
      }
      sawPreLinkSnapshot = true
      expect(existsSync(path)).toBe(false)
      const entries = readdirSync(stageDir)
      expect(entries.some((name) => name.endsWith('.held'))).toBe(true)
      expect(entries.some((name) => name.endsWith('.rollback'))).toBe(false)
      copyStageSnapshot(stageDir, snapshotDir)
    }
    race.onDirSync = (syncDir) => {
      if (sawPreLinkSnapshot) {
        syncOrderAfterLink.push(syncDir)
      }
    }

    await backend.write(chosen, expected)
    race.onDirSync = null
    expect(sawPreLinkSnapshot).toBe(true)
    expect(syncOrderAfterLink).toEqual([dir, stageDir])
    expect(readFileSync(path, 'utf8')).toBe(chosen)
    expect(recoveryNames(dir, stageDir)).toEqual([])

    // 1) backend.read() + subsequent backend.write() recover cleanly from the pre-link crash state.
    const readHome = cloneCrashedHome(snapshotDir)
    const recoveredBackend = createAntigravityFileCredentialBackend(readHome.tokenPath)
    expect((await recoveredBackend.read())?.contents).toBe(expected)
    expect(readFileSync(readHome.tokenPath, 'utf8')).toBe(expected)
    expect(statSync(readHome.tokenPath).mode & 0o777).toBe(0o600)
    expect(recoveryNames(readHome.cliDir, readHome.stageDir)).toEqual([])
    await recoveredBackend.write(chosen, expected)
    expect(readFileSync(readHome.tokenPath, 'utf8')).toBe(chosen)

    // 2) Orca-home Google chat launch login copy heals instead of returning 'pending'.
    const launchHome = cloneCrashedHome(snapshotDir)
    const chatHome = mkdtempSync(join(tmpdir(), 'agy-chat-home-'))
    dirs.push(chatHome)
    mkdirSync(join(chatHome, 'antigravity-acp'), { recursive: true, mode: 0o700 })
    expect(await copyAgyLoginIntoOrcaHome(chatHome, launchHome.userHome, true)).toBe(true)
    expect(readFileSync(launchHome.tokenPath, 'utf8')).toBe(expected)
    expect(readFileSync(join(chatHome, 'antigravity-acp', 'antigravity-oauth-token'), 'utf8')).toBe(
      expected
    )

    // 3) Discovery home preparation heals instead of throwing a switching error.
    const discoveryHome = cloneCrashedHome(snapshotDir)
    const discoveryFolder = mkdtempSync(join(tmpdir(), 'agy-discovery-'))
    dirs.push(discoveryFolder)
    const args = await agyDiscoveryHomeArgs(discoveryFolder, discoveryHome.geminiDir)
    const copiedHome = args[args.indexOf('--gemini-dir') + 1]!
    expect(readFileSync(discoveryHome.tokenPath, 'utf8')).toBe(expected)
    expect(
      readFileSync(join(copiedHome, 'antigravity-cli', 'antigravity-oauth-token'), 'utf8')
    ).toBe(expected)

    // 4) Credential presence probe heals instead of staying locked.
    const presenceHome = cloneCrashedHome(snapshotDir)
    expect(await agyCredentialPresence(presenceHome.userHome, { env: { SSH_TTY: '1' } })).toBe(
      'present'
    )
    expect(readFileSync(presenceHome.tokenPath, 'utf8')).toBe(expected)

    // 5) Mismatch restore (restoreHeldViaRollback) also keeps `.held` until the canonical link succeeds.
    const mismatch = tokenFile()
    writeFileSync(mismatch.path, expected, { mode: 0o600 })
    const mismatchBackend = createAntigravityFileCredentialBackend(mismatch.path)
    race.onBeforeRename = (from) => {
      if (from === mismatch.path) {
        race.onBeforeRename = null
        publishStandalone(mismatch.path)
      }
    }
    let sawRestorePreLink = false
    race.onLink = (source, target) => {
      if (target === mismatch.path) {
        sawRestorePreLink = true
        expect(source.endsWith('.held')).toBe(true)
        expect(readdirSync(mismatch.stageDir).some((name) => name.endsWith('.rollback'))).toBe(
          false
        )
      }
    }
    await expect(mismatchBackend.write(chosen, expected)).rejects.toThrow(CONFLICT)
    expect(sawRestorePreLink).toBe(true)
    expect(readFileSync(mismatch.path, 'utf8')).toBe(STANDALONE)
    expect(recoveryNames(mismatch.dir, mismatch.stageDir)).toEqual([])
  })

  it('recovers when lock lease expires before link and only transitions to rollback after canonical publish fails dir fsync', async () => {
    const { dir, path, stageDir } = tokenFile()
    const expected = credential('current')
    const chosen = credential('chosen')
    writeFileSync(path, expected, { mode: 0o600 })
    const backend = createAntigravityFileCredentialBackend(path)

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
    race.onHeldRename = () => {
      race.onHeldRename = null
      vi.setSystemTime(1_000_000 + CREDENTIAL_LOCK_STALE_MS)
    }

    await expect(backend.write(chosen, expected)).rejects.toThrow(CONFLICT)
    expect(existsSync(path)).toBe(false)
    expect(readdirSync(stageDir).some((name) => name.endsWith('.held'))).toBe(true)
    expect(readdirSync(stageDir).some((name) => name.endsWith('.rollback'))).toBe(false)

    vi.useRealTimers()
    expect((await backend.read())?.contents).toBe(expected)
    expect(readFileSync(path, 'utf8')).toBe(expected)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(recoveryNames(dir, stageDir)).toEqual([])

    // Post-publish dir fsync EIO moves held -> rollback only after `chosen` is already live.
    let failedDirSync = false
    race.onDirSync = (syncDir) => {
      if (syncDir === dir && !failedDirSync) {
        failedDirSync = true
        throw Object.assign(new Error('io error'), { code: 'EIO' })
      }
    }
    const publishError = await backend.write(chosen, expected).catch((reason: unknown) => reason)
    expect(publishError).toMatchObject({ message: 'io error', published: true })
    expect(readFileSync(path, 'utf8')).toBe(chosen)
    expect(readdirSync(stageDir).some((name) => name.endsWith('.rollback'))).toBe(true)
    expect(readdirSync(stageDir).some((name) => name.endsWith('.held'))).toBe(false)

    // Subsequent explicit logout does not resurrect the old credential from `.rollback`.
    race.onDirSync = null
    unlinkSync(path)
    await expect(backend.read()).rejects.toThrow(/recovery credential/)
    expect(existsSync(path)).toBe(false)

    // Once a live credential is present again, `.rollback` is archived off-path cleanly.
    writeFileSync(path, chosen, { mode: 0o600 })
    expect((await backend.read())?.contents).toBe(chosen)
    expect(
      readFileSync(join(stageDir, 'archive', 'antigravity-oauth-token.unconfirmed'), 'utf8')
    ).toBe(expected)
  })

  it('prevents logout resurrection when the lock lease expires after canonical publish', async () => {
    const expected = credential('current')
    const chosen = credential('chosen')
    const postLinkHome = mkdtempSync(join(tmpdir(), 'agy-post-link-logout-'))
    dirs.push(postLinkHome)
    const postLinkCliDir = join(postLinkHome, '.gemini', 'antigravity-cli')
    mkdirSync(postLinkCliDir, { recursive: true, mode: 0o700 })
    const postLinkToken = join(postLinkCliDir, 'antigravity-oauth-token')
    const postLinkStage = antigravityCredentialStageDir(postLinkToken)
    writeFileSync(postLinkToken, expected, { mode: 0o600 })
    const postLinkBackend = createAntigravityFileCredentialBackend(postLinkToken)

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(2_000_000)
    race.onDirSync = (syncDir) => {
      if (syncDir === postLinkCliDir) {
        race.onDirSync = null
        expect(readdirSync(postLinkStage).some((name) => name.endsWith('.rollback'))).toBe(true)
        expect(readdirSync(postLinkStage).some((name) => name.endsWith('.held'))).toBe(false)
        vi.setSystemTime(2_000_000 + CREDENTIAL_LOCK_STALE_MS)
      }
    }

    await postLinkBackend.write(chosen, expected)
    vi.useRealTimers()
    expect(readFileSync(postLinkToken, 'utf8')).toBe(chosen)
    expect(readdirSync(postLinkStage).some((name) => name.endsWith('.rollback'))).toBe(true)
    expect(readdirSync(postLinkStage).some((name) => name.endsWith('.held'))).toBe(false)

    // Simulate standalone agy logout: neither launch copy nor read resurrects `expected`.
    unlinkSync(postLinkToken)
    const chatHome = mkdtempSync(join(tmpdir(), 'agy-post-link-chat-'))
    dirs.push(chatHome)
    mkdirSync(join(chatHome, 'antigravity-acp'), { recursive: true, mode: 0o700 })
    expect(await copyAgyLoginIntoOrcaHome(chatHome, postLinkHome, true)).toBe('pending')
    expect(existsSync(postLinkToken)).toBe(false)
    await expect(postLinkBackend.read()).rejects.toThrow(/recovery credential/)
    expect(existsSync(postLinkToken)).toBe(false)

    // Fresh standalone sign-in heals cleanly and archives `.rollback` off-path.
    publishStandalone(postLinkToken)
    expect((await postLinkBackend.read())?.contents).toBe(STANDALONE)
    expect(
      readFileSync(join(postLinkStage, 'archive', 'antigravity-oauth-token.unconfirmed'), 'utf8')
    ).toBe(expected)
  })
})

function copyStageSnapshot(fromStageDir: string, toStageDir: string): void {
  chmodSync(toStageDir, 0o700)
  for (const name of readdirSync(fromStageDir)) {
    const src = join(fromStageDir, name)
    const dst = join(toStageDir, name)
    const meta = lstatSync(src)
    if (meta.isDirectory()) {
      mkdirSync(dst, { mode: 0o700 })
      for (const child of readdirSync(src)) {
        const childSrc = join(src, child)
        const childDst = join(dst, child)
        copyFileSync(childSrc, childDst)
        chmodSync(childDst, lstatSync(childSrc).mode & 0o777)
        utimesSync(childDst, 1, 1)
      }
      utimesSync(dst, 1, 1)
    } else {
      copyFileSync(src, dst)
      chmodSync(dst, meta.mode & 0o777)
    }
  }
}

function cloneCrashedHome(snapshotDir: string): {
  userHome: string
  geminiDir: string
  cliDir: string
  tokenPath: string
  stageDir: string
} {
  const userHome = mkdtempSync(join(tmpdir(), 'agy-crashed-home-'))
  dirs.push(userHome)
  const geminiDir = join(userHome, '.gemini')
  const cliDir = join(geminiDir, 'antigravity-cli')
  mkdirSync(cliDir, { recursive: true, mode: 0o700 })
  const tokenPath = join(cliDir, 'antigravity-oauth-token')
  const stageDir = antigravityCredentialStageDir(tokenPath)
  mkdirSync(stageDir, { mode: 0o700 })
  copyStageSnapshot(snapshotDir, stageDir)
  return { userHome, geminiDir, cliDir, tokenPath, stageDir }
}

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
