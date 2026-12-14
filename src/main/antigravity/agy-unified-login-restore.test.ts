import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as AppEnvironment from '../../shared/app-lifecycle/app-environment'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import { agyCredentialPresence } from './agy-credential-presence'
import { agyDiscoveryHomeArgs } from './agy-discovery-home'
import { copyAgyLoginIntoAppDataDir, copyAgyLoginIntoOrcaHome } from './agy-login-copy'
import { createAntigravityHostCredentialBackend } from './native-credential-backend'
import { credential } from './native-account-test-fixtures'
import {
  ANTIGRAVITY_LEGACY_TOKEN_FILE as LEGACY,
  ANTIGRAVITY_UNIFIED_SESSION_FILE as FLAG,
  ANTIGRAVITY_UNIFIED_TOKEN_FILE as UNIFIED,
  resolveActiveAntigravitySlot
} from './native-credential-slot'

// The host this process runs agy on, whose saved-account selection Orca restores into agy's home.
const host = vi.hoisted(() => ({ home: '' }))
vi.mock('../../shared/app-lifecycle/app-environment', async (original) => ({
  ...(await original<typeof AppEnvironment>()),
  getAppEnvironment: () => ({ getPath: () => host.home })
}))

const unified = (subject: string) =>
  JSON.stringify({ ...JSON.parse(credential(subject)), unified: true })
const roots: string[] = []
let userHome: string
let agyDir: string

function tempDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'agy-unified-restore-'))
  roots.push(root)
  return root
}

/** The login agy started in `folder` signs in with: the slot its flag selects, and that token. */
async function loginIn(folder: string): Promise<string | null> {
  const slot = await resolveActiveAntigravitySlot({
    userHome: tempDir(),
    appDataDir: folder,
    keyringBypassed: true,
    env: process.env
  })
  const file = join(folder, slot === 'unified' ? UNIFIED : LEGACY)
  return existsSync(file) ? readFileSync(file, 'utf8') : null
}

/** Every isolated home Orca prepares from agy's own login: a chat slot, a chat home, and the
 *  discovery homes started from agy's home and from that chat home. */
async function isolatedHomes(): Promise<string[]> {
  const slot = tempDir()
  expect(await copyAgyLoginIntoAppDataDir(slot, userHome, true, process.env)).toBe(true)
  const chatHome = tempDir()
  mkdirSync(join(chatHome, 'antigravity-acp'))
  expect(await copyAgyLoginIntoOrcaHome(chatHome, userHome, true, process.env)).toBe(true)
  const fromOwn = tempDir()
  await agyDiscoveryHomeArgs(fromOwn, join(userHome, '.gemini'), { env: process.env })
  const fromChat = tempDir()
  await agyDiscoveryHomeArgs(fromChat, chatHome, { env: process.env })
  return [
    slot,
    join(chatHome, 'antigravity-acp'),
    join(fromOwn, 'agy-home', 'antigravity-cli'),
    join(fromChat, 'agy-home', 'antigravity-acp')
  ]
}

beforeEach(() => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  // agy's file store, as on WSL, SSH and Linux without a session bus.
  vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '1')
  vi.stubEnv('AGY_UNIFIED_LOGIN', '')
  userHome = tempDir()
  agyDir = join(userHome, '.gemini', 'antigravity-cli')
  mkdirSync(agyDir, { recursive: true })
  host.home = userHome
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  host.home = ''
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === 'win32')(
  "isolated homes hold exactly agy's own file login",
  () => {
    it('runs as a restored unified saved account, not the legacy login left beside it', async () => {
      writeFileSync(join(agyDir, LEGACY), credential('A'), { mode: 0o600 })
      // The user selects saved account B, a unified login; Orca restores it into agy's home.
      AGY_HOST_SELECTION.note({ selectedAccountId: 'b', accounts: [{ id: 'b', email: null }] })
      await createAntigravityHostCredentialBackend(userHome).write(unified('B'), credential('A'))
      expect(await loginIn(agyDir)).toBe(unified('B'))

      for (const home of await isolatedHomes()) {
        expect(await loginIn(home)).toBe(unified('B'))
      }
    })

    it('drops the flag from every home once a legacy saved account is restored', async () => {
      writeFileSync(join(agyDir, LEGACY), credential('A'), { mode: 0o600 })
      await createAntigravityHostCredentialBackend(userHome).write(unified('B'), credential('A'))
      // A chat slot staged while B was agy's login holds B's files.
      const slot = tempDir()
      for (const name of [LEGACY, UNIFIED, FLAG]) {
        writeFileSync(join(slot, name), readFileSync(join(agyDir, name)), { mode: 0o600 })
      }
      expect(await loginIn(slot)).toBe(unified('B'))

      AGY_HOST_SELECTION.note({ selectedAccountId: 'c', accounts: [{ id: 'c', email: null }] })
      await createAntigravityHostCredentialBackend(userHome).write(credential('C'), unified('B'))
      expect(existsSync(join(agyDir, FLAG))).toBe(false)

      // That slot is refreshed at the next chat start, and fresh homes start the same.
      expect(await copyAgyLoginIntoAppDataDir(slot, userHome, true, process.env)).toBe(true)
      for (const home of [slot, ...(await isolatedHomes())]) {
        expect(existsSync(join(home, FLAG))).toBe(false)
        expect(await loginIn(home)).toBe(credential('C'))
      }
    })

    it('neither copies nor counts the unified slot where AGY_UNIFIED_LOGIN turns it off', async () => {
      writeFileSync(join(agyDir, LEGACY), credential('A'), { mode: 0o600 })
      writeFileSync(join(agyDir, UNIFIED), unified('B'), { mode: 0o600 })
      writeFileSync(join(agyDir, FLAG), '', { mode: 0o600 })
      vi.stubEnv('AGY_UNIFIED_LOGIN', '0')

      for (const home of await isolatedHomes()) {
        expect(existsSync(join(home, UNIFIED))).toBe(false)
        expect(existsSync(join(home, FLAG))).toBe(false)
        expect(readFileSync(join(home, LEGACY), 'utf8')).toBe(credential('A'))
      }

      // agy would ignore a unified-only login here, so it is no login at all.
      rmSync(join(agyDir, LEGACY))
      expect(await agyCredentialPresence(userHome, { env: process.env })).toBe('absent')
      vi.stubEnv('AGY_UNIFIED_LOGIN', 'On')
      expect(await agyCredentialPresence(userHome, { env: process.env })).toBe('present')
    })
  }
)
