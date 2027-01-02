import { mkdirSync, mkdtempSync, renameSync, rmdirSync, rmSync } from 'node:fs'
import type * as fsPromises from 'node:fs/promises'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import { DesktopBackendSecretStore } from '../backend/desktop-backend-secret-store'
import {
  DESKTOP_SECRETS_SEAL_METHOD,
  DESKTOP_SECRETS_UNSEAL_METHOD,
  DesktopSecretsSealParamsSchema,
  DesktopSecretsUnsealParamsSchema
} from '../../shared/backend/desktop-secrets-contract'
import { createOrcadSecretStore } from '../orcad/credentials/orcad-secret-store'
import {
  CredentialDecryptionError,
  readStoredCredentialToken,
  writeEncryptedCredential
} from './integration-credential-file'
import { createIntegrationTokenFileCache } from './integration-token-file-cache'
import { orcaUserDir } from './orca-user-directory'
import { setJiraFetchTransport } from '../jira/authenticated-request'
import { connect, getStatus, selectSite, testConnection } from '../jira/client'
import { getTokenDir } from '../jira/site-credential-store'
import { jiraStatusOptions } from '../runtime/rpc/methods/integrations/jira/jira-refused-sites'
import { addIssueComment } from '../jira/jira-issue-mutations'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({
  ...(await actual<typeof os>()),
  homedir: () => home.dir
}))

const fsFaults = vi.hoisted(
  (): {
    statSuffix: string
    onStat: ((path: string) => boolean) | null
    onRead: ((path: string) => boolean) | null
  } => ({
    statSuffix: '',
    onStat: null,
    onRead: null
  })
)
vi.mock('node:fs/promises', async (actual) => {
  const real = await actual<typeof fsPromises>()
  return {
    ...real,
    stat: (...args: Parameters<typeof real.stat>) => {
      const target = String(args[0])
      return (fsFaults.statSuffix && target.endsWith(fsFaults.statSuffix)) ||
        fsFaults.onStat?.(target)
        ? Promise.reject(Object.assign(new Error('EBUSY'), { code: 'EBUSY' }))
        : real.stat(...args)
    },
    readFile: (...args: Parameters<typeof real.readFile>) =>
      fsFaults.onRead?.(String(args[0]))
        ? Promise.reject(Object.assign(new Error('EBUSY'), { code: 'EBUSY' }))
        : real.readFile(...args)
  }
})

describe('integration-credential-file async secret sealing', () => {
  let dir: string
  let syncStore: SecretStore

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-integration-cred-'))
    home.dir = dir
    const orcadStore = createOrcadSecretStore()
    await orcadStore.prepare({
      keyDir: dir,
      platform: 'linux',
      env: {},
      legacyKeyring: null,
      machineIdentity: () => '0123456789abcdef0123456789abcdef'
    })
    syncStore = orcadStore
  })

  afterEach(() => {
    fsFaults.statSuffix = ''
    fsFaults.onStat = null
    fsFaults.onRead = null
    _resetSecretStoreForTests()
    setJiraFetchTransport(null)
    rmSync(dir, { recursive: true, force: true })
  })

  it('rethrows secrets-unavailable, disconnect, and abort errors without reporting an unreadable credential', async () => {
    const sealed = syncStore.encryptString('jira_secret_token')
    const tokenPath = join(dir, 'jira-token.enc')

    let mode: 'unavailable' | 'disconnected' | 'abort' | 'overload' | 'corrupt' | 'ok' =
      'unavailable'
    const backendStore = new DesktopBackendSecretStore(
      async (method, params) => {
        if (method === DESKTOP_SECRETS_SEAL_METHOD) {
          const { plaintext } = DesktopSecretsSealParamsSchema.parse(params)
          return { ciphertext: syncStore.encryptString(plaintext).toString('base64') }
        }
        if (method === DESKTOP_SECRETS_UNSEAL_METHOD) {
          if (mode === 'unavailable') {
            throw new Error('secrets_unavailable: encryption is unavailable')
          }
          if (mode === 'disconnected') {
            throw new Error('Orca disconnected. Try again after it reconnects.')
          }
          if (mode === 'abort') {
            const abortError = new Error('Operation cancelled')
            abortError.name = 'AbortError'
            throw abortError
          }
          if (mode === 'overload') {
            throw new Error(
              'Too many secrets requests. Try again when the current requests finish.'
            )
          }
          if (mode === 'corrupt') {
            throw new Error('secrets_unseal_failed')
          }
          const { ciphertext } = DesktopSecretsUnsealParamsSchema.parse(params)
          return {
            plaintext: syncStore.decryptString(Buffer.from(ciphertext, 'base64')),
            shouldReEncrypt: false
          }
        }
        throw new Error(`unexpected method: ${method}`)
      },
      {
        encryptionAvailable: true,
        electronSyncAvailable: true,
        protectionGap: null,
        sealing: { kind: 'os-keychain' },
        mockKeychain: false
      }
    )
    setSecretStore(backendStore)
    await writeEncryptedCredential('Jira', tokenPath, 'jira_secret_token')

    for (const nextMode of ['unavailable', 'disconnected', 'abort', 'overload'] as const) {
      mode = nextMode
      const err = await readStoredCredentialToken('Jira', sealed).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(Error)
      expect(err).not.toBeInstanceOf(CredentialDecryptionError)
    }

    // Concurrent reads stay bounded below the backend secrets RPC limit and all succeed.
    let inFlight = 0
    let maxInFlight = 0
    const boundedStore = new DesktopBackendSecretStore(
      async (method, params) => {
        if (method === DESKTOP_SECRETS_UNSEAL_METHOD) {
          inFlight += 1
          maxInFlight = Math.max(maxInFlight, inFlight)
          await Promise.resolve()
          inFlight -= 1
          const { ciphertext } = DesktopSecretsUnsealParamsSchema.parse(params)
          return {
            plaintext: syncStore.decryptString(Buffer.from(ciphertext, 'base64')),
            shouldReEncrypt: false
          }
        }
        throw new Error(`unexpected method: ${method}`)
      },
      {
        encryptionAvailable: true,
        electronSyncAvailable: true,
        protectionGap: null,
        sealing: { kind: 'os-keychain' },
        mockKeychain: false
      }
    )
    setSecretStore(boundedStore)
    const results = await Promise.all(
      Array.from({ length: 65 }, () => readStoredCredentialToken('Jira', sealed))
    )
    expect(results.every((r) => r === 'jira_secret_token')).toBe(true)
    expect(maxInFlight).toBeLessThanOrEqual(8)
    setSecretStore(backendStore)

    // Token file cache must not poison its error state on transient disconnects and must recover on retry.
    const cache = createIntegrationTokenFileCache({
      service: 'Jira',
      filePath: () => tokenPath
    })
    mode = 'disconnected'
    expect(await cache.read('site-1')).toBeNull()
    expect(await cache.error('site-1')).toBeUndefined()

    mode = 'ok'
    expect(await cache.read('site-1')).toBe('jira_secret_token')

    mode = 'corrupt'
    await expect(readStoredCredentialToken('Jira', sealed)).rejects.toBeInstanceOf(
      CredentialDecryptionError
    )
  })

  it('ends after two reads when checks alternate between working and failing', async () => {
    setSecretStore(syncStore)
    const tokenPath = join(dir, 'alternating-token.enc')
    await writeEncryptedCredential('Jira', tokenPath, 'jira_secret_token')

    for (const failRead of [false, true]) {
      const cache = createIntegrationTokenFileCache({
        service: 'Jira',
        filePath: () => tokenPath
      })
      let stats = 0
      let reads = 0
      // Odd checks work, even checks fail (bounded so a broken loop terminates to assert the count).
      fsFaults.onStat = (target) => target === tokenPath && ++stats <= 20 && stats % 2 === 0
      fsFaults.onRead = (target) => {
        if (target === tokenPath) {
          reads += 1
        }
        return failRead && target === tokenPath
      }

      expect(await cache.read('site-1')).toBe(failRead ? null : 'jira_secret_token')
      expect(reads).toBe(2)

      fsFaults.onStat = null
      fsFaults.onRead = null
    }
  })

  describe('a saved Jira login', () => {
    const signIn = (host: string, apiToken: string) =>
      connect({ siteUrl: `https://${host}`, email: 'ada@example.com', apiToken })
    const refused = async () =>
      (await getStatus()).sites?.flatMap((site) => (site.accessRefused ? [site.siteUrl] : []))
    const ok = () => Response.json({ id: '1', accountId: 'ada', displayName: 'Ada' })
    const unauthorized = () => new Response('<html>Sign in</html>', { status: 401 })

    beforeEach(async () => {
      setSecretStore(syncStore)
      setJiraFetchTransport(async () => ok())
      await signIn('side.example.com', 'side-token')
      await signIn('main.example.com', 'main-token')
    })

    it('survives a refused request, keeps its site selected and works again by itself', async () => {
      const before = await getStatus()
      setJiraFetchTransport(async () => unauthorized())
      await expect(addIssueComment('APP-1', 'hello')).rejects.toMatchObject({ status: 401 })

      const after = await getStatus()
      expect(after.sites?.map((site) => site.siteUrl)).toEqual([
        'https://main.example.com',
        'https://side.example.com'
      ])
      expect(after.selectedSiteId).toBe(before.selectedSiteId)
      expect(after.credentialError).toBeUndefined()
      expect(await refused()).toEqual(['https://main.example.com'])
      // A paired client from before refusals were kept must still see the site as gone.
      const older = await getStatus(jiraStatusOptions({ clientKind: 'runtime' }))
      expect(older.sites?.map((site) => site.siteUrl)).toEqual(['https://side.example.com'])
      expect(older.selectedSiteId).toBe(older.sites?.[0]?.id)

      setJiraFetchTransport(async () =>
        Response.json({ id: '1' }, { headers: { 'X-Seraph-LoginReason': 'AUTHENTICATED_FAILED' } })
      )
      await addIssueComment('APP-1', 'hello')
      expect(await refused()).toEqual(['https://main.example.com'])

      const hosts: string[] = []
      setJiraFetchTransport(async (url) => {
        hosts.push(new URL(url).host)
        return ok()
      })
      await expect(addIssueComment('APP-1', 'hello')).resolves.toMatchObject({ ok: true })
      expect(hosts).toEqual(['main.example.com'])
      expect(await refused()).toEqual([])
    })

    it('keeps its token and address when a reconnect cannot read the saved sites', async () => {
      // A scoped token works only through the gateway, the old one only at the site's own address.
      setJiraFetchTransport(async (url, init) => {
        if (url.endsWith('/_edge/tenant_info')) {
          return Response.json({ cloudId: '11111111-2222-4333-8444-555555555555' })
        }
        const sent = new Headers(init?.headers).get('authorization')
        const scoped = sent === `Basic ${btoa('ada@example.com:scoped-token')}`
        return scoped === (new URL(url).host === 'api.atlassian.com') ? ok() : unauthorized()
      })
      expect(await signIn('cloud.atlassian.net', 'old-token')).toMatchObject({ ok: true })
      const before = await getStatus()

      const list = join(orcaUserDir(), 'jira-sites.json')
      renameSync(list, `${list}.aside`)
      mkdirSync(list)
      expect(await signIn('cloud.atlassian.net', 'scoped-token')).toMatchObject({ ok: false })
      rmdirSync(list)
      renameSync(`${list}.aside`, list)

      expect(await testConnection()).toMatchObject({ ok: true })
      expect(await getStatus()).toEqual(before)
      expect(await signIn('cloud.atlassian.net', 'scoped-token')).toMatchObject({ ok: true })
    })

    it('ignores a late answer for a token that was replaced meanwhile', async () => {
      const late = async (answer: () => Response) => {
        const held = Promise.withResolvers<Response>()
        const sent = Promise.withResolvers<void>()
        setJiraFetchTransport(() => {
          sent.resolve()
          return held.promise
        })
        const comment = addIssueComment('APP-1', 'hello').catch(() => undefined)
        await sent.promise
        return async () => {
          held.resolve(answer())
          await comment
        }
      }

      const refuseOld = await late(unauthorized)
      setJiraFetchTransport(async () => ok())
      await signIn('main.example.com', 'second-token')
      await addIssueComment('APP-1', 'loads the second token')
      await refuseOld()
      expect(await refused()).toEqual([])

      const acceptSecond = await late(ok)
      setJiraFetchTransport(async () => ok())
      await signIn('main.example.com', 'third-token')
      setJiraFetchTransport(async () => unauthorized())
      await addIssueComment('APP-1', 'hello').catch(() => undefined)
      await acceptSecond()
      expect(await refused()).toEqual(['https://main.example.com'])
    })

    it('stays saved when its file cannot be checked during selection, then goes once deleted', async () => {
      const before = await getStatus()
      const mainSite = before.sites?.find((site) => site.siteUrl === 'https://main.example.com')
      const sideSite = before.sites?.find((site) => site.siteUrl === 'https://side.example.com')
      expect(mainSite).toBeDefined()
      expect(sideSite).toBeDefined()
      const mainTokenFile = `${Buffer.from(mainSite!.id).toString('base64url')}.enc`

      fsFaults.statSuffix = mainTokenFile
      const selected = await selectSite(sideSite!.id)
      fsFaults.statSuffix = ''

      expect(selected.selectedSiteId).toBe(sideSite!.id)
      expect(selected.sites?.map((site) => site.siteUrl)).toEqual([
        'https://main.example.com',
        'https://side.example.com'
      ])
      expect((await getStatus()).sites?.map((site) => site.siteUrl)).toEqual([
        'https://main.example.com',
        'https://side.example.com'
      ])
      const hosts: string[] = []
      setJiraFetchTransport(async (url) => {
        hosts.push(new URL(url).host)
        return ok()
      })
      expect(await testConnection(mainSite!.id)).toMatchObject({ ok: true })
      expect(hosts).toEqual(['main.example.com'])

      rmSync(join(getTokenDir(), mainTokenFile))
      const afterDelete = await selectSite(sideSite!.id)
      expect(afterDelete.selectedSiteId).toBe(sideSite!.id)
      expect(afterDelete.sites?.map((site) => site.siteUrl)).toEqual(['https://side.example.com'])
    })
  })
})
