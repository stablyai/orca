import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { getOrcaCloudSessionPath } from './cloud-session/profile-cloud-session-store'
import { connectDevOrcaCloudProfile } from './cloud-auth/profile-cloud-dev-service'
import { ensureActiveOrcaProfile } from './profile-index-store'
import { OrcaAccountService } from './orca-account-service'

let directory: string
let account: OrcaAccountService
let quitting: boolean
let sessionFile: string
let sent: PromiseWithResolvers<void>
let reply: PromiseWithResolvers<Response>

function signIn(): void {
  connectDevOrcaCloudProfile(ensureActiveOrcaProfile(directory), directory)
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-account-deletion-'))
  vi.stubEnv('ORCA_CLOUD_API_URL', 'https://auth.example.test')
  vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'client-sample')
  vi.stubEnv('ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION', '1')
  vi.stubEnv('ORCA_CLOUD_DEV_AUTH', '0')
  vi.stubEnv('ORCA_CLOUD_DEV_USER_ID', 'user-a')
  vi.stubEnv('ORCA_CLOUD_DEV_EMAIL', 'user-a@example.test')
  sent = Promise.withResolvers<void>()
  reply = Promise.withResolvers<Response>()
  setMainHttpClient({
    fetch: async (url) => {
      if (url.endsWith('/account/deletion')) {
        sent.resolve()
        return reply.promise
      }
      return new Response(null, { status: 204 })
    },
    proxySession: () => null
  })
  quitting = false
  signIn()
  const profileId = ensureActiveOrcaProfile(directory).profile.id
  sessionFile = getOrcaCloudSessionPath(profileId, directory)
  account = new OrcaAccountService({
    openBrowser: async () => {},
    userDataPath: () => directory,
    isShuttingDown: () => quitting,
    accountBoundLinks: { profileId: () => profileId, refusal: () => null }
  })
})

afterEach(async () => {
  await account.settleSignOuts()
  setMainHttpClient(null)
  vi.unstubAllEnvs()
  rmSync(directory, { recursive: true, force: true })
})

it('finishes a confirmed deletion at quit if the window never dismisses the warning', async () => {
  reply.resolve(Response.json({ status: 'started_with_problem' }))
  const result = await account.accountDeletionStart('user-a@example.test', 'user-a')
  expect(result.status).toBe('started_with_problem')
  expect(existsSync(sessionFile)).toBe(true)
  quitting = true
  await expect(account.signOut()).rejects.toThrow(/shutting down/)
  await account.finishAccountDeletionOnQuit(1000)
  expect(existsSync(sessionFile)).toBe(false)
  expect(ensureActiveOrcaProfile(directory).profile.cloud).toBeUndefined()
  expect(account.avatarWriteSession()).toBeNull()
})

it.each(['original', 'replacement'])(
  'handles a deletion reply during quit on the %s login',
  async (login) => {
    const deletion = account.accountDeletionStart('user-a@example.test', 'user-a')
    await sent.promise
    if (login === 'replacement') {
      signIn()
    }
    quitting = true
    const finishing = account.finishAccountDeletionOnQuit(1000)
    reply.resolve(Response.json({ status: 'deleting' }))
    await finishing
    expect((await deletion).status).toBe('deleting')
    expect(existsSync(sessionFile)).toBe(login === 'replacement')
    expect(account.getAuthStatus().state).toBe(login === 'replacement' ? 'connected' : 'local')
  }
)

it('does not write after the quit deadline or admit a new deletion during shutdown', async () => {
  const deletion = account.accountDeletionStart('user-a@example.test', 'user-a')
  await sent.promise
  quitting = true
  await account.finishAccountDeletionOnQuit(0)
  reply.resolve(Response.json({ status: 'deleting' }))
  await deletion
  expect((await account.accountDeletionStart('user-a@example.test', 'user-a')).status).toBe(
    'failed'
  )
  expect(account.getAuthStatus().state).toBe('connected')
  expect(existsSync(sessionFile)).toBe(true)
})
