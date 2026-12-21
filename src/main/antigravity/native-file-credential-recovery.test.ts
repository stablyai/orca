import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as agyGate from '../../shared/shell/launch/agents/agy-shell-function'
import { agyCredentialPresence } from './agy-credential-presence'
import { agyDiscoveryHomeArgs } from './agy-discovery-home'
import { copyAgyLoginIntoOrcaHome } from './agy-login-copy'
import { credential } from './native-account-test-fixtures'
import { CREDENTIAL_LOCK_STALE_MS } from './native-file-credential-lock'
import { antigravityCredentialStageDir } from './native-file-credential-stage'
import { createAntigravityFileCredentialBackend } from './native-file-credentials'

const CONFLICT =
  'The native Antigravity credential changed during selection; refresh before retrying.'
const STANDALONE = credential('standalone-agy')

type RecoveryWatch = {
  onBeforeRename: ((from: string, to: string) => void) | null
  onAfterRename: ((from: string, to: string) => Promise<void> | void) | null
  onHeldRename: ((heldPath: string) => Promise<void> | void) | null
  onDirSync: ((dirPath: string) => void) | null
}

const race = vi.hoisted((): RecoveryWatch => ({
  onBeforeRename: null,
  onAfterRename: null,
  onHeldRename: null,
  onDirSync: null
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  return {
    ...actual,
    open: async (
      path: Parameters<typeof actual.open>[0],
      flags: Parameters<typeof actual.open>[1],
      mode?: Parameters<typeof actual.open>[2]
    ) => {
      const handle = await actual.open(path, flags, mode)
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
      if (typeof from === 'string' && typeof to === 'string') {
        await race.onAfterRename?.(from, to)
      }
      if (typeof to === 'string' && to.endsWith('.held')) {
        await race.onHeldRename?.(to)
      }
    }
  }
})

const dirs: string[] = []

let gateSpy: { mockRestore(): void } | undefined

beforeEach(() => {
  gateSpy = vi.spyOn(agyGate, 'agyProfileRoutingEnabled').mockReturnValue(false)
  race.onBeforeRename = null
  race.onAfterRename = null
  race.onHeldRename = null
  race.onDirSync = null
})

afterEach(() => {
  gateSpy?.mockRestore()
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

describe.skipIf(process.platform === 'win32')('POSIX Antigravity token-file crash recovery', () => {
  it('keeps displaced credentials auto-recoverable across a crash before commit and heals reads, launches, discovery, and presence', async () => {
    const { dir, path, stageDir } = tokenFile()
    const expected = credential('current')
    const chosen = credential('chosen')
    writeFileSync(path, expected, { mode: 0o600 })
    const backend = createAntigravityFileCredentialBackend(path)

    const snapshotDir = mkdtempSync(join(tmpdir(), 'agy-crash-snap-'))
    dirs.push(snapshotDir)
    let sawPreCommitSnapshot = false
    const syncOrderAfterCommit: string[] = []
    race.onBeforeRename = (from, to) => {
      if (to !== path || !from.endsWith('.tmp') || sawPreCommitSnapshot) {
        return
      }
      sawPreCommitSnapshot = true
      expect(existsSync(path)).toBe(false)
      const entries = readdirSync(stageDir)
      const heldName = entries.find((name) => name.endsWith('.held'))
      expect(heldName).toBeDefined()
      expect(entries.includes(heldName!.replace(/\.held$/, '.tmp'))).toBe(true)
      expect(entries.some((name) => name.endsWith('.rollback'))).toBe(false)
      copyStageSnapshot(stageDir, snapshotDir)
    }
    race.onDirSync = (syncDir) => {
      if (sawPreCommitSnapshot) {
        syncOrderAfterCommit.push(syncDir)
      }
    }

    await backend.write(chosen, expected)
    race.onBeforeRename = null
    race.onDirSync = null
    expect(sawPreCommitSnapshot).toBe(true)
    expect(syncOrderAfterCommit).toEqual([dir, stageDir])
    expect(readFileSync(path, 'utf8')).toBe(chosen)
    expect(recoveryNames(dir, stageDir)).toEqual([])

    // 1) backend.read() + subsequent backend.write() recover cleanly from the pre-commit crash state.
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

    // 5) Mismatch restore (restoreHeldAtomic) keeps `.held` + `.tmp` paired until atomic rename restores canonical path.
    const mismatch = tokenFile()
    writeFileSync(mismatch.path, expected, { mode: 0o600 })
    const mismatchBackend = createAntigravityFileCredentialBackend(mismatch.path)
    let sawRestorePreRename = false
    race.onBeforeRename = (from, to) => {
      if (from === mismatch.path) {
        publishStandalone(mismatch.path)
      } else if (to === mismatch.path && from.endsWith('.held')) {
        sawRestorePreRename = true
        const entries = readdirSync(mismatch.stageDir)
        const heldName = entries.find((name) => name.endsWith('.held'))
        expect(heldName).toBeDefined()
        expect(entries.includes(heldName!.replace(/\.held$/, '.tmp'))).toBe(true)
      }
    }
    await expect(mismatchBackend.write(chosen, expected)).rejects.toThrow(CONFLICT)
    race.onBeforeRename = null
    expect(sawRestorePreRename).toBe(true)
    expect(readFileSync(mismatch.path, 'utf8')).toBe(STANDALONE)
    expect(recoveryNames(mismatch.dir, mismatch.stageDir)).toEqual([])
  })

  it('recovers when lock lease expires before commit and never resurrects after post-publish dir fsync failure plus logout', async () => {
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
    const preCommitEntries = readdirSync(stageDir)
    const heldEntry = preCommitEntries.find((name) => name.endsWith('.held'))
    expect(heldEntry).toBeDefined()
    expect(preCommitEntries.includes(heldEntry!.replace(/\.held$/, '.tmp'))).toBe(true)

    vi.useRealTimers()
    expect((await backend.read())?.contents).toBe(expected)
    expect(readFileSync(path, 'utf8')).toBe(expected)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(recoveryNames(dir, stageDir)).toEqual([])

    // Post-publish dir fsync EIO occurs after atomic rename(temp, path): `<id>.tmp` is already gone.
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
    expect(readdirSync(stageDir).some((name) => name.endsWith('.held'))).toBe(true)
    expect(readdirSync(stageDir).some((name) => name.endsWith('.tmp'))).toBe(false)

    // Subsequent explicit logout never resurrects `expected`; read archives the post-publish hold off-path and returns null.
    race.onDirSync = null
    unlinkSync(path)
    expect(await backend.read()).toBeNull()
    expect(existsSync(path)).toBe(false)
    const archiveDir = join(stageDir, 'archive')
    const unconfirmed = join(archiveDir, 'antigravity-oauth-token.unconfirmed')
    expect(statSync(archiveDir).mode & 0o777).toBe(0o700)
    expect(readFileSync(unconfirmed, 'utf8')).toBe(expected)
    expect(statSync(unconfirmed).mode & 0o777).toBe(0o600)

    await backend.write(STANDALONE, null)
    expect((await backend.read())?.contents).toBe(STANDALONE)
  })

  it('prevents logout resurrection when the lock lease expires after canonical publish', async () => {
    const expected = credential('current')
    const chosen = credential('chosen')
    const postCommitHome = mkdtempSync(join(tmpdir(), 'agy-post-commit-logout-'))
    dirs.push(postCommitHome)
    const postCommitCliDir = join(postCommitHome, '.gemini', 'antigravity-cli')
    mkdirSync(postCommitCliDir, { recursive: true, mode: 0o700 })
    const postCommitToken = join(postCommitCliDir, 'antigravity-oauth-token')
    const postCommitStage = antigravityCredentialStageDir(postCommitToken)
    writeFileSync(postCommitToken, expected, { mode: 0o600 })
    const postCommitBackend = createAntigravityFileCredentialBackend(postCommitToken)

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(2_000_000)
    race.onDirSync = (syncDir) => {
      if (syncDir === postCommitCliDir) {
        race.onDirSync = null
        expect(readdirSync(postCommitStage).some((name) => name.endsWith('.held'))).toBe(true)
        expect(readdirSync(postCommitStage).some((name) => name.endsWith('.tmp'))).toBe(false)
        vi.setSystemTime(2_000_000 + CREDENTIAL_LOCK_STALE_MS)
      }
    }

    await postCommitBackend.write(chosen, expected)
    vi.useRealTimers()
    expect(readFileSync(postCommitToken, 'utf8')).toBe(chosen)
    expect(readdirSync(postCommitStage).some((name) => name.endsWith('.held'))).toBe(true)
    expect(readdirSync(postCommitStage).some((name) => name.endsWith('.tmp'))).toBe(false)

    // Simulate standalone agy logout: launch copy, presence, and read never resurrect `expected`.
    unlinkSync(postCommitToken)
    const chatHome = mkdtempSync(join(tmpdir(), 'agy-post-commit-chat-'))
    dirs.push(chatHome)
    mkdirSync(join(chatHome, 'antigravity-acp'), { recursive: true, mode: 0o700 })
    writeFileSync(join(chatHome, 'antigravity-acp', 'antigravity-oauth-token'), chosen, {
      mode: 0o600
    })
    expect(await copyAgyLoginIntoOrcaHome(chatHome, postCommitHome, true)).toBe(true)
    expect(existsSync(join(chatHome, 'antigravity-acp', 'antigravity-oauth-token'))).toBe(false)
    expect(existsSync(postCommitToken)).toBe(false)
    expect(await agyCredentialPresence(postCommitHome, { env: { SSH_TTY: '1' } })).toBe('absent')
    expect(await postCommitBackend.read()).toBeNull()
    expect(existsSync(postCommitToken)).toBe(false)
    const unconfirmed = join(postCommitStage, 'archive', 'antigravity-oauth-token.unconfirmed')
    expect(readFileSync(unconfirmed, 'utf8')).toBe(expected)
    expect(statSync(unconfirmed).mode & 0o777).toBe(0o600)

    await postCommitBackend.write(STANDALONE, null)
    expect((await postCommitBackend.read())?.contents).toBe(STANDALONE)
  })

  it('never resurrects the previous login after an immediate post-commit or mismatch-restore crash plus standalone logout', async () => {
    const { path, stageDir } = tokenFile()
    const expected = credential('current')
    const chosen = credential('chosen')
    writeFileSync(path, expected, { mode: 0o600 })
    const backend = createAntigravityFileCredentialBackend(path)

    // Capture the exact post-commit crash state immediately after `rename(temp, path)` (before fsync or `rm(held)`).
    const postCommitSnapshot = mkdtempSync(join(tmpdir(), 'agy-post-commit-snap-'))
    dirs.push(postCommitSnapshot)
    let sawPostCommit = false
    race.onAfterRename = (from, to) => {
      if (to === path && from.endsWith('.tmp') && !sawPostCommit) {
        sawPostCommit = true
        expect(readFileSync(path, 'utf8')).toBe(chosen)
        const entries = readdirSync(stageDir)
        expect(entries.some((name) => name.endsWith('.held'))).toBe(true)
        expect(entries.some((name) => name.endsWith('.tmp'))).toBe(false)
        copyStageSnapshot(stageDir, postCommitSnapshot)
      }
    }
    await backend.write(chosen, expected)
    race.onAfterRename = null
    expect(sawPostCommit).toBe(true)

    const assertArchivedOffPath = (homeStageDir: string): void => {
      const archiveDir = join(homeStageDir, 'archive')
      const unconfirmed = join(archiveDir, 'antigravity-oauth-token.unconfirmed')
      expect(statSync(archiveDir).mode & 0o777).toBe(0o700)
      expect(readFileSync(unconfirmed, 'utf8')).toBe(expected)
      expect(statSync(unconfirmed).mode & 0o777).toBe(0o600)
      expect(readdirSync(homeStageDir)).toEqual(['archive'])
    }

    // 1) backend.read() returns null, archives held off-path, and subsequent write(next, null) succeeds.
    const readHome = cloneCrashedHome(postCommitSnapshot)
    const readBackend = createAntigravityFileCredentialBackend(readHome.tokenPath)
    expect(await readBackend.read()).toBeNull()
    expect(existsSync(readHome.tokenPath)).toBe(false)
    assertArchivedOffPath(readHome.stageDir)
    await readBackend.write(STANDALONE, null)
    expect((await readBackend.read())?.contents).toBe(STANDALONE)

    // 2) copyAgyLoginIntoOrcaHome() clears any stale chat copy and never resurrects `expected`.
    const launchHome = cloneCrashedHome(postCommitSnapshot)
    const chatHome = mkdtempSync(join(tmpdir(), 'agy-post-commit-launch-chat-'))
    dirs.push(chatHome)
    mkdirSync(join(chatHome, 'antigravity-acp'), { recursive: true, mode: 0o700 })
    writeFileSync(join(chatHome, 'antigravity-acp', 'antigravity-oauth-token'), chosen, {
      mode: 0o600
    })
    expect(await copyAgyLoginIntoOrcaHome(chatHome, launchHome.userHome, true)).toBe(true)
    expect(existsSync(launchHome.tokenPath)).toBe(false)
    expect(existsSync(join(chatHome, 'antigravity-acp', 'antigravity-oauth-token'))).toBe(false)
    assertArchivedOffPath(launchHome.stageDir)

    // 3) agyDiscoveryHomeArgs() succeeds without copying or resurrecting `expected`.
    const discoveryHome = cloneCrashedHome(postCommitSnapshot)
    const discoveryFolder = mkdtempSync(join(tmpdir(), 'agy-post-commit-discovery-'))
    dirs.push(discoveryFolder)
    const args = await agyDiscoveryHomeArgs(discoveryFolder, discoveryHome.geminiDir)
    const copiedHome = args[args.indexOf('--gemini-dir') + 1]!
    expect(existsSync(discoveryHome.tokenPath)).toBe(false)
    expect(existsSync(join(copiedHome, 'antigravity-cli', 'antigravity-oauth-token'))).toBe(false)
    assertArchivedOffPath(discoveryHome.stageDir)

    // 4) agyCredentialPresence() reports 'absent' and never resurrects `expected`.
    const presenceHome = cloneCrashedHome(postCommitSnapshot)
    expect(await agyCredentialPresence(presenceHome.userHome, { env: { SSH_TTY: '1' } })).toBe(
      'absent'
    )
    expect(existsSync(presenceHome.tokenPath)).toBe(false)
    assertArchivedOffPath(presenceHome.stageDir)

    // 5) Crash immediately after mismatch restore `rename(held, path)` + standalone logout never resurrects anything.
    const mismatch = tokenFile()
    writeFileSync(mismatch.path, expected, { mode: 0o600 })
    const mismatchBackend = createAntigravityFileCredentialBackend(mismatch.path)
    const mismatchSnapshot = mkdtempSync(join(tmpdir(), 'agy-mismatch-restore-snap-'))
    dirs.push(mismatchSnapshot)
    let sawPostMismatchRestore = false
    race.onBeforeRename = (from) => {
      if (from === mismatch.path) {
        race.onBeforeRename = null
        publishStandalone(mismatch.path)
      }
    }
    race.onAfterRename = (from, to) => {
      if (to === mismatch.path && from.endsWith('.held') && !sawPostMismatchRestore) {
        sawPostMismatchRestore = true
        expect(readFileSync(mismatch.path, 'utf8')).toBe(STANDALONE)
        expect(readdirSync(mismatch.stageDir).some((name) => name.endsWith('.held'))).toBe(false)
        copyStageSnapshot(mismatch.stageDir, mismatchSnapshot)
      }
    }
    await expect(mismatchBackend.write(chosen, expected)).rejects.toThrow(CONFLICT)
    race.onAfterRename = null
    expect(sawPostMismatchRestore).toBe(true)

    const mismatchLogoutHome = cloneCrashedHome(mismatchSnapshot)
    const mismatchLogoutBackend = createAntigravityFileCredentialBackend(
      mismatchLogoutHome.tokenPath
    )
    expect(await mismatchLogoutBackend.read()).toBeNull()
    expect(existsSync(mismatchLogoutHome.tokenPath)).toBe(false)
    expect(recoveryNames(mismatchLogoutHome.cliDir, mismatchLogoutHome.stageDir)).toEqual([])
  })
})
