import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as AppEnvironment from '../../shared/app-lifecycle/app-environment'
import type * as NativeFileCredentials from './native-file-credentials'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import { agyCredentialPresence } from './agy-credential-presence'
import { agyDiscoveryHomeArgs } from './agy-discovery-home'
import {
  copyAgyLoginIntoAppDataDir,
  copyAgyLoginIntoOrcaHome,
  removeAgyLoginFromAppDataDir
} from './agy-login-copy'
import { stripAntigravitySessionSlotDir } from './antigravity-session-slot-cleanup'

const LEGACY = 'antigravity-oauth-token'
const UNIFIED = 'antigravity-oauth-token-unified'
const MARKER = 'antigravity-oauth-token-unified-session'
const host = vi.hoisted(() => ({ home: '' }))
vi.mock('../../shared/app-lifecycle/app-environment', async (original) => {
  const actual = await original<typeof AppEnvironment>()
  return {
    ...actual,
    getAppEnvironment: () => ({ getPath: () => host.home })
  }
})
// Unset: agy's store choice as on this machine; set: a host that does (or doesn't) use files.
const store = vi.hoisted((): { files: boolean | null } => ({ files: null }))
vi.mock('./native-file-credentials', async (original) => {
  const actual = await original<typeof NativeFileCredentials>()
  return {
    ...actual,
    antigravityUsesFileStoreAsync: async (env: NodeJS.ProcessEnv) =>
      store.files ?? actual.antigravityUsesFileStoreAsync(env)
  }
})
vi.mock('./native-windows-credentials', async (original) => ({
  ...(await original<object>()),
  getAntigravityWindowsHome: () => host.home
}))

/** The host this process runs agy on is `home`, with `selected` its selected saved account. */
function hostSelection(home: string, selected: string | null): void {
  host.home = home
  AGY_HOST_SELECTION.note({
    selectedAccountId: selected,
    accounts: selected ? [{ id: selected, email: null }] : []
  })
}

// agy's file store, as on WSL, SSH and Linux without a session bus.
const FILE_STORE: NodeJS.ProcessEnv = { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' }
const roots: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  store.files = null
  hostSelection('', null)
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function tempDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'agy-unified-login-'))
  roots.push(root)
  return root
}

/** A user home where agy keeps its file login; `legacy` adds the legacy token beside it. */
function userHomeWith(files: { legacy?: boolean; unified?: boolean; marker?: boolean }) {
  const userHome = tempDir()
  const agyDir = join(userHome, '.gemini', 'antigravity-cli')
  mkdirSync(agyDir, { recursive: true })
  if (files.legacy) {
    writeFileSync(join(agyDir, LEGACY), '{"token":"legacy"}', { mode: 0o600 })
  }
  if (files.unified) {
    writeFileSync(join(agyDir, UNIFIED), 'unified-login', { mode: 0o600 })
  }
  if (files.marker) {
    writeFileSync(join(agyDir, MARKER), '', { mode: 0o600 })
  }
  return { userHome, agyDir }
}

describe("agy's unified login in isolated homes", () => {
  it('copies the unified token and its session marker into a slot', async () => {
    const { userHome } = userHomeWith({ unified: true, marker: true })
    const slot = tempDir()
    expect(await copyAgyLoginIntoAppDataDir(slot, userHome, true, FILE_STORE)).toBe(true)
    expect(readFileSync(join(slot, UNIFIED), 'utf8')).toBe('unified-login')
    expect(readFileSync(join(slot, MARKER), 'utf8')).toBe('')
  })

  it('keeps the flag beside a stale legacy token in an upgraded agy home with no saved account selected', async () => {
    // agy itself signs in from the unified login here, ignoring the legacy token beside the flag.
    const { userHome } = userHomeWith({ legacy: true, unified: true, marker: true })
    hostSelection(userHome, null)
    const slot = tempDir()
    expect(await copyAgyLoginIntoAppDataDir(slot, userHome, true, FILE_STORE)).toBe(true)
    expect(existsSync(join(slot, LEGACY))).toBe(true)
    expect(existsSync(join(slot, UNIFIED))).toBe(true)
    expect(existsSync(join(slot, MARKER))).toBe(true)

    const folder = tempDir()
    await agyDiscoveryHomeArgs(folder, join(userHome, '.gemini'), { env: FILE_STORE })
    expect(existsSync(join(folder, 'agy-home', 'antigravity-cli', MARKER))).toBe(true)
  })

  it('lets a restored saved account win: no flag beside its legacy token', async () => {
    // Saved account B restored as the legacy token, on a host that also has an `agy login` session.
    const { userHome } = userHomeWith({ legacy: true, unified: true, marker: true })
    hostSelection(userHome, 'acct-b')
    const slot = tempDir()
    writeFileSync(join(slot, MARKER), '')
    expect(await copyAgyLoginIntoAppDataDir(slot, userHome, true, FILE_STORE)).toBe(true)
    expect(readFileSync(join(slot, LEGACY), 'utf8')).toBe('{"token":"legacy"}')
    expect(readFileSync(join(slot, UNIFIED), 'utf8')).toBe('unified-login')
    expect(existsSync(join(slot, MARKER))).toBe(false)

    const folder = tempDir()
    await agyDiscoveryHomeArgs(folder, join(userHome, '.gemini'), { env: FILE_STORE })
    expect(existsSync(join(folder, 'agy-home', 'antigravity-cli', LEGACY))).toBe(true)
    expect(existsSync(join(folder, 'agy-home', 'antigravity-cli', MARKER))).toBe(false)
  })

  it("follows the launch's own saved-account answer over the host selection", async () => {
    const { userHome } = userHomeWith({ legacy: true, unified: true, marker: true })
    hostSelection(userHome, null)
    const restored = tempDir()
    const opts = { savedAccount: true }
    expect(await copyAgyLoginIntoAppDataDir(restored, userHome, true, FILE_STORE, opts)).toBe(true)
    expect(existsSync(join(restored, MARKER))).toBe(false)

    hostSelection(userHome, 'acct-b')
    const foreign = tempDir()
    const none = { savedAccount: false }
    expect(await copyAgyLoginIntoAppDataDir(foreign, userHome, true, FILE_STORE, none)).toBe(true)
    expect(existsSync(join(foreign, MARKER))).toBe(true)
  })

  it('signs a chat and its model listings in the same way', async () => {
    for (const selected of [null, 'acct-b']) {
      const { userHome } = userHomeWith({ legacy: true, unified: true, marker: true })
      hostSelection(userHome, selected)
      const chatHome = tempDir()
      mkdirSync(join(chatHome, 'antigravity-acp'))
      const savedAccount = selected !== null
      expect(
        await copyAgyLoginIntoOrcaHome(chatHome, userHome, true, FILE_STORE, { savedAccount })
      ).toBe(true)
      const fromOwn = tempDir()
      await agyDiscoveryHomeArgs(fromOwn, join(userHome, '.gemini'), { env: FILE_STORE })
      const fromChat = tempDir()
      await agyDiscoveryHomeArgs(fromChat, chatHome, { env: FILE_STORE })
      const staged = existsSync(join(chatHome, 'antigravity-acp', MARKER))
      expect(staged).toBe(!savedAccount)
      expect(existsSync(join(fromOwn, 'agy-home', 'antigravity-cli', MARKER))).toBe(staged)
      expect(existsSync(join(fromChat, 'agy-home', 'antigravity-acp', MARKER))).toBe(staged)
      expect(existsSync(join(fromChat, 'agy-home', 'antigravity-acp', UNIFIED))).toBe(true)
    }
  })

  it("ignores a saved account selected for another host's agy home", async () => {
    const { userHome } = userHomeWith({ legacy: true, unified: true, marker: true })
    hostSelection(tempDir(), 'acct-b')
    const slot = tempDir()
    expect(await copyAgyLoginIntoAppDataDir(slot, userHome, true, FILE_STORE)).toBe(true)
    expect(existsSync(join(slot, MARKER))).toBe(true)
  })

  it('copies a unified-only login and never creates a marker agy does not have', async () => {
    const { userHome } = userHomeWith({ unified: true })
    const slot = tempDir()
    writeFileSync(join(slot, MARKER), '')
    expect(await copyAgyLoginIntoAppDataDir(slot, userHome, true, FILE_STORE)).toBe(true)
    expect(readFileSync(join(slot, UNIFIED), 'utf8')).toBe('unified-login')
    expect(existsSync(join(slot, MARKER))).toBe(false)
    expect(existsSync(join(slot, LEGACY))).toBe(false)
  })

  it('never copies a marker without its token, and drops a marker copy left without one', async () => {
    const { userHome } = userHomeWith({ marker: true })
    const slot = tempDir()
    writeFileSync(join(slot, MARKER), '')
    expect(await copyAgyLoginIntoAppDataDir(slot, userHome, true, FILE_STORE)).toBe(true)
    expect(existsSync(join(slot, MARKER))).toBe(false)
    expect(existsSync(join(slot, UNIFIED))).toBe(false)
  })

  it('removes unified copies after sign-out and for non-Google methods', async () => {
    const signedIn = userHomeWith({ unified: true, marker: true })
    const slot = tempDir()
    expect(await copyAgyLoginIntoAppDataDir(slot, signedIn.userHome, true, FILE_STORE)).toBe(true)
    expect(existsSync(join(slot, MARKER))).toBe(true)
    expect(await copyAgyLoginIntoAppDataDir(slot, signedIn.userHome, false, FILE_STORE)).toBe(true)
    expect(existsSync(join(slot, UNIFIED))).toBe(false)
    expect(existsSync(join(slot, MARKER))).toBe(false)

    expect(await copyAgyLoginIntoAppDataDir(slot, signedIn.userHome, true, FILE_STORE)).toBe(true)
    expect(existsSync(join(slot, UNIFIED))).toBe(true)
    rmSync(join(signedIn.agyDir, UNIFIED))
    rmSync(join(signedIn.agyDir, MARKER))
    expect(await copyAgyLoginIntoAppDataDir(slot, signedIn.userHome, true, FILE_STORE)).toBe(true)
    expect(existsSync(join(slot, UNIFIED))).toBe(false)
    expect(existsSync(join(slot, MARKER))).toBe(false)
  })

  it('keeps a good unified copy while agy is mid-rewrite, without failing the launch', async () => {
    const { userHome, agyDir } = userHomeWith({ legacy: true, unified: true, marker: true })
    const slot = tempDir()
    expect(await copyAgyLoginIntoAppDataDir(slot, userHome, true, FILE_STORE)).toBe(true)
    writeFileSync(join(agyDir, UNIFIED), '')
    expect(await copyAgyLoginIntoAppDataDir(slot, userHome, true, FILE_STORE)).toBe(true)
    expect(readFileSync(join(slot, UNIFIED), 'utf8')).toBe('unified-login')

    // A fresh naming home with a good legacy login still starts, holding no unified login.
    const naming = tempDir()
    expect(await copyAgyLoginIntoAppDataDir(naming, userHome, true, FILE_STORE)).toBe(true)
    expect(readFileSync(join(naming, LEGACY), 'utf8')).toBe('{"token":"legacy"}')
    expect(existsSync(join(naming, UNIFIED))).toBe(false)
  })

  it('gives discovery homes the unified token and marker', async () => {
    const { userHome } = userHomeWith({ unified: true, marker: true })
    const folder = tempDir()
    await agyDiscoveryHomeArgs(folder, join(userHome, '.gemini'), { env: FILE_STORE })
    const target = join(folder, 'agy-home', 'antigravity-cli')
    expect(readFileSync(join(target, UNIFIED), 'utf8')).toBe('unified-login')
    expect(existsSync(join(target, MARKER))).toBe(true)
    expect(existsSync(join(target, LEGACY))).toBe(false)
  })

  it('never gives a discovery home a marker without its token', async () => {
    const { userHome } = userHomeWith({ legacy: true, marker: true })
    const ownFolder = tempDir()
    await agyDiscoveryHomeArgs(ownFolder, join(userHome, '.gemini'), { env: FILE_STORE })
    expect(existsSync(join(ownFolder, 'agy-home', 'antigravity-cli', LEGACY))).toBe(true)
    expect(existsSync(join(ownFolder, 'agy-home', 'antigravity-cli', MARKER))).toBe(false)

    // An Orca chat home left with a stale flag beside its legacy copy.
    const orcaHome = tempDir()
    mkdirSync(join(orcaHome, 'antigravity-acp'))
    writeFileSync(join(orcaHome, 'antigravity-acp', LEGACY), '{"token":"legacy"}')
    writeFileSync(join(orcaHome, 'antigravity-acp', MARKER), '')
    const folder = tempDir()
    await agyDiscoveryHomeArgs(folder, orcaHome, { env: FILE_STORE })
    expect(existsSync(join(folder, 'agy-home', 'antigravity-acp', LEGACY))).toBe(true)
    expect(existsSync(join(folder, 'agy-home', 'antigravity-acp', MARKER))).toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'writes unified copies private even from a world-readable source',
    async () => {
      const { userHome, agyDir } = userHomeWith({ legacy: true, unified: true, marker: true })
      chmodSync(join(agyDir, LEGACY), 0o644)
      chmodSync(join(agyDir, UNIFIED), 0o644)
      chmodSync(join(agyDir, MARKER), 0o644)
      const slot = tempDir()
      const folder = tempDir()
      expect(await copyAgyLoginIntoAppDataDir(slot, userHome, true, FILE_STORE)).toBe(true)
      await agyDiscoveryHomeArgs(folder, join(userHome, '.gemini'), { env: FILE_STORE })
      const discovery = join(folder, 'agy-home', 'antigravity-cli')
      for (const path of [slot, discovery].flatMap((dir) => [
        join(dir, UNIFIED),
        join(dir, MARKER)
      ])) {
        expect(statSync(path).mode & 0o777).toBe(0o600)
      }
      // The legacy login's discovery copy too, which copyFile made with the source's mode.
      expect(statSync(join(discovery, LEGACY)).mode & 0o777).toBe(0o600)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'never copies a stale unified token on a macOS keychain host, and drops an earlier copy',
    async () => {
      // agy's hour on its files after a keyring timeout left a unified token; it is back on the keychain.
      vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      const { userHome } = userHomeWith({ legacy: true, unified: true })
      const slot = tempDir()
      writeFileSync(join(slot, UNIFIED), 'stale-copy')
      expect(await copyAgyLoginIntoAppDataDir(slot, userHome, true, {})).toBe(true)
      expect(existsSync(join(slot, LEGACY))).toBe(true)
      expect(existsSync(join(slot, UNIFIED))).toBe(false)

      const own = tempDir()
      await agyDiscoveryHomeArgs(own, join(userHome, '.gemini'), { env: {} })
      expect(existsSync(join(own, 'agy-home', 'antigravity-cli', UNIFIED))).toBe(false)
      const chatHome = tempDir()
      mkdirSync(join(chatHome, 'antigravity-acp'))
      writeFileSync(join(chatHome, 'antigravity-acp', UNIFIED), 'stale-copy')
      const fromChat = tempDir()
      await agyDiscoveryHomeArgs(fromChat, chatHome, { env: {} })
      expect(existsSync(join(fromChat, 'agy-home', 'antigravity-acp', UNIFIED))).toBe(false)
    }
  )

  it.each(['linux', 'win32'] as const)(
    'leaves the flag alone and copies no unified token on a %s keyring host',
    async (platform) => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
      store.files = false
      // A stale unified token and flag in agy's home: its unified login is in the OS store.
      const stale = userHomeWith({ legacy: true, unified: true, marker: true })
      const slot = tempDir()
      expect(await copyAgyLoginIntoAppDataDir(slot, stale.userHome, true, {})).toBe(true)
      expect(existsSync(join(slot, LEGACY))).toBe(true)
      expect(existsSync(join(slot, UNIFIED))).toBe(false)
      expect(existsSync(join(slot, MARKER))).toBe(false)

      // A flag already in a slot isn't Orca's to remove there, even with no unified file at home.
      const plain = userHomeWith({ legacy: true })
      const flagged = tempDir()
      writeFileSync(join(flagged, MARKER), '')
      expect(await copyAgyLoginIntoAppDataDir(flagged, plain.userHome, true, {})).toBe(true)
      expect(existsSync(join(flagged, MARKER))).toBe(true)
    }
  )

  it("copies the unified login during agy's hour on its files after a keyring timeout", async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    store.files = false
    const { userHome, agyDir } = userHomeWith({ unified: true, marker: true })
    // agy timed out on the keyring just now, so it reads and writes only its files for an hour.
    mkdirSync(join(agyDir, 'cache'))
    writeFileSync(join(agyDir, 'cache', 'antigravity-keyring-unavailable'), '')
    const slot = tempDir()
    expect(await copyAgyLoginIntoAppDataDir(slot, userHome, true, {})).toBe(true)
    expect(readFileSync(join(slot, UNIFIED), 'utf8')).toBe('unified-login')
    expect(existsSync(join(slot, MARKER))).toBe(true)
  })

  it('never counts a unified token without its session flag as a file login', async () => {
    const { userHome } = userHomeWith({ unified: true })
    expect(await agyCredentialPresence(userHome, { env: FILE_STORE })).toBe('absent')
  })

  it('reports a unified-only file login as present', async () => {
    const { userHome } = userHomeWith({ unified: true, marker: true })
    expect(await agyCredentialPresence(userHome, { env: FILE_STORE })).toBe('present')
  })

  it.each([UNIFIED, `${UNIFIED}.1-abc.tmp`])(
    'strips a session slot holding only %s, without its flag',
    async (name) => {
      const slot = join(tempDir(), 'slot')
      mkdirSync(slot)
      writeFileSync(join(slot, name), 'unified-login')
      expect(await stripAntigravitySessionSlotDir(slot, tempDir())).toBe(true)
      expect(existsSync(join(slot, name))).toBe(false)
    }
  )

  it('strips unified copies from session slots', async () => {
    const slot = join(tempDir(), 'slot')
    mkdirSync(slot)
    writeFileSync(join(slot, UNIFIED), 'unified-login')
    writeFileSync(join(slot, MARKER), '')
    writeFileSync(join(slot, `${UNIFIED}.1-abc.tmp`), 'unified-login')
    expect(await stripAntigravitySessionSlotDir(slot, tempDir())).toBe(true)
    expect(existsSync(join(slot, UNIFIED))).toBe(false)
    expect(existsSync(join(slot, MARKER))).toBe(false)
    expect(existsSync(join(slot, `${UNIFIED}.1-abc.tmp`))).toBe(false)

    writeFileSync(join(slot, UNIFIED), 'unified-login')
    await removeAgyLoginFromAppDataDir(slot, tempDir())
    expect(existsSync(join(slot, UNIFIED))).toBe(false)
  })
})
