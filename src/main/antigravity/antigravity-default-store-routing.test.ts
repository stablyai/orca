import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as gate from '../../shared/shell/launch/agents/agy-shell-function'
import * as backend from './native-credential-backend'
import * as native from './native-file-credentials'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { credential } from './native-account-test-fixtures'
import { ANTIGRAVITY_SESSION_STORE_HOOKS as stores } from './antigravity-session-store-hooks'
import { antigravitySessionSlotDir } from './antigravity-session-store'
let data: string, home: string, app: string, slot: string
const token = 'antigravity-oauth-token'
beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), 'agy-default-'))
  home = join(data, 'user')
  app = join(home, '.gemini', 'antigravity-cli')
  slot = antigravitySessionSlotDir(data, 'chat')
  await mkdir(app, { recursive: true })
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  vi.spyOn(native, 'antigravityUsesFileStoreAsync').mockResolvedValue(false)
  vi.spyOn(backend, 'createAntigravityHostCredentialBackend').mockReturnValue({
    read: async () => parseAntigravityNativeCredential(credential('me')),
    write: async () => {
      throw new Error('unexpected host write')
    }
  })
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(data, { recursive: true, force: true })
})
async function resume(source: string, key = false) {
  await mkdir(join(source, 'conversations'), { recursive: true })
  await writeFile(join(source, 'conversations', 'old.db'), 'history')
  return stores.prepareSessionStore!({
    dataDirectory: data,
    sessionId: 'chat',
    resumeNativeId: 'old',
    accountHome: { variable: 'GEMINI_HOME', path: join(home, '.gemini') },
    env: { HOME: home, USERPROFILE: home },
    assertCurrent: () => {},
    ...(key ? { antigravityChatAuth: { method: 'gemini-api-key' as const } } : {})
  })
}
it('resumes a private conversation with a keyring-only system login', async () => {
  await resume(slot)
  expect(await readFile(join(slot, token), 'utf8')).toBe(credential('me'))
  expect(await readdir(app)).toEqual([])
})
it('keeps API key state private and leaves the outside conversation intact', async () => {
  const store = await resume(app, true)
  expect(resolve(store!.args![1], store!.args![3])).toBe(slot)
  await store?.commitMigration?.()
  expect(await readFile(join(app, 'conversations', 'old.db'), 'utf8')).toBe('history')
  expect(await readdir(slot)).not.toContain(token)
})
