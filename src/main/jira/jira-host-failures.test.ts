import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import type * as os from 'node:os'
import { join } from 'node:path'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof os>()
  return { ...actual, homedir: () => home.dir || actual.homedir() }
})
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'
import type { JiraIssue, JiraSite, JiraSiteSelection } from '#shared/jira/jira-types'
import { IssueKey, ListIssues, SearchIssues } from '#shared/rpc-contract/jira/jira-params'
import { setJiraFetchTransport } from './authenticated-request'
import { getStatus } from './client'
import { getSiteId } from './site-identity'
import { saveToken, writeSiteFile } from './site-credential-store'
import type { IpcHandleListener } from '../ipc/lazy-ipc-handle-group'
import { registerJiraHandlers } from '../ipc/jira/register-handlers'
import { RuntimeJiraCommands } from '../runtime/integrations/jira/runtime-jira-commands'
import { JIRA_METHODS } from '../runtime/rpc/methods/integrations/jira/jira'

let workHome = ''
let keyringUnavailable = false

function makeSite(slug: string): JiraSite {
  const siteUrl = `https://${slug}.example.test`
  const email = `dev@${slug}.example.test`
  return {
    id: getSiteId(siteUrl, email),
    siteUrl,
    email,
    displayName: `${slug} user`,
    accountId: `acc-${slug}`,
    authType: 'cloud'
  }
}

function makeRawIssue(slug: string, n: number) {
  return {
    id: `${slug}-${n}`,
    key: `${slug.toUpperCase()}-${n}`,
    fields: {
      summary: `Issue ${n}`,
      status: { id: '1', name: 'Open', statusCategory: { key: 'new', name: 'To Do' } },
      issuetype: { id: '10', name: 'Task' },
      project: { id: '100', key: slug.toUpperCase(), name: `${slug} Project` },
      labels: [],
      created: '2026-01-01T00:00:00.000Z',
      updated: `2026-01-01T00:${String(n % 60).padStart(2, '0')}:00.000Z`
    }
  }
}

async function seedSites(
  specs: { slug: string; token: string }[],
  selectedSiteId: JiraSiteSelection = 'all'
): Promise<JiraSite[]> {
  const sub = await mkdtemp(join(workHome, 'reg-'))
  home.dir = sub
  const sites: JiraSite[] = []
  for (const spec of specs) {
    const site = makeSite(spec.slug)
    sites.push(site)
    if (spec.token === 'corrupt') {
      const dir = join(sub, '.orca', 'jira-tokens')
      await mkdir(dir, { recursive: true })
      await writeFile(
        join(dir, `${Buffer.from(site.id).toString('base64url')}.enc`),
        Buffer.from([0x00, 0xff, 0xfe, 0x01])
      )
    } else {
      await saveToken(site.id, spec.token)
    }
  }
  await writeSiteFile({
    version: 1,
    activeSiteId: sites[0]?.id ?? null,
    selectedSiteId: sites.length > 0 ? selectedSiteId : null,
    sites
  })
  return sites
}

function getIpcHandlers() {
  const map = new Map<string, IpcHandleListener>()
  registerJiraHandlers({
    handle: (channel, fn) => {
      map.set(channel, fn)
    }
  })
  return {
    get: (channel: string) => {
      const fn = map.get(channel)
      return fn
        ? (event: unknown, args?: unknown): Promise<unknown> =>
            Promise.resolve(Reflect.apply(fn, undefined, [event, args]))
        : undefined
    }
  }
}

function getRpcHandler(name: string) {
  const found = JIRA_METHODS.find((method) => method.name === name)
  if (!found) {
    throw new Error(`Missing RPC method ${name}`)
  }
  return (params: unknown, context: unknown, emit?: (event: unknown) => void): Promise<unknown> =>
    Promise.resolve(Reflect.apply(found.handler, undefined, [params, context, emit]))
}

function makeRuntime(): RuntimeJiraCommands {
  return new RuntimeJiraCommands({
    getSettings: () => ({}),
    getAgentEnvironment: () => undefined
  })
}

beforeAll(async () => {
  workHome = await mkdtemp(join(tmpdir(), 'jira-host-failures-'))
})

beforeEach(() => {
  keyringUnavailable = false
  setJiraFetchTransport(null)
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`ENC:${plain}`, 'utf8'),
    decryptString: (buf) => {
      if (keyringUnavailable) {
        throw new Error('secrets_unavailable: keyring locked')
      }
      const text = buf.toString('utf8')
      if (!text.startsWith('ENC:')) {
        throw new Error('decryption failed')
      }
      return text.slice(4)
    },
    describeProtectionGap: () => null
  })
})

afterAll(async () => {
  setJiraFetchTransport(null)
  _resetSecretStoreForTests()
  home.dir = ''
  if (workHome) {
    await rm(workHome, { recursive: true, force: true })
  }
})

it('preserves legacy arrays when reportUnreadableSites is omitted and reports per-site failures when opted in on both listIssues and searchIssues', async () => {
  const [unreadable, refused] = await seedSites([
    { slug: 'unreadable', token: 'corrupt' },
    { slug: 'refused', token: 'tok-refused' },
    { slug: 'healthy', token: 'tok-healthy' }
  ])
  setJiraFetchTransport(async (url) => {
    if (url.includes('/field')) {
      return new Response(JSON.stringify([]), { status: 200 })
    }
    if (url.includes('refused.example.test')) {
      return new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 })
    }
    return new Response(
      JSON.stringify({
        issues: [makeRawIssue('healthy', 1), makeRawIssue('healthy', 2)],
        isLast: true
      }),
      { status: 200 }
    )
  })

  const ipc = getIpcHandlers()
  const runtime = makeRuntime()
  const rpcList = getRpcHandler('jira.listIssues')
  const rpcSearch = getRpcHandler('jira.searchIssues')

  const legacyList = await ipc.get('jira:listIssues')!(
    {},
    { filter: 'assigned', limit: 30, siteId: 'all' }
  )
  const legacySearch = await rpcSearch(
    SearchIssues.parse({ jql: 'project = H', limit: 30, siteId: 'all' }),
    { runtime }
  )

  expect(Array.isArray(legacyList)).toBe(true)
  expect(Array.isArray(legacySearch)).toBe(true)
  expect(Array.isArray(legacyList) ? legacyList.map((issue: JiraIssue) => issue.key) : []).toEqual([
    'HEALTHY-2',
    'HEALTHY-1'
  ])
  expect(legacySearch).toEqual(legacyList)

  const optedList = await rpcList(
    ListIssues.parse({
      filter: 'assigned',
      limit: 30,
      siteId: 'all',
      reportUnreadableSites: true
    }),
    { runtime }
  )
  const optedSearch = await ipc.get('jira:searchIssues')!(
    {},
    { jql: 'project = H', limit: 30, siteId: 'all', reportUnreadableSites: true }
  )

  for (const reply of [optedList, optedSearch]) {
    expect(reply).toEqual({
      items: legacyList,
      errors: [
        {
          siteId: unreadable.id,
          siteHost: 'unreadable.example.test',
          message:
            'Could not decrypt saved Jira credential. Approve Keychain access or reconnect Jira.'
        },
        {
          siteId: refused.id,
          siteHost: 'refused.example.test',
          message: 'Error 401: Unauthorized'
        }
      ]
    })
    const wire = JSON.stringify(reply)
    expect(wire).not.toContain('tok-')
    expect(wire).not.toContain('@refused.example.test')
    expect(wire).not.toContain('@unreadable.example.test')
  }
})

it('rejects opted-in total failures (preferring 400, then operational, then login), rejects when no sites are saved, and reports unreadable credentials without breaking login state', async () => {
  const [siteA] = await seedSites([
    { slug: 'all-fail-a', token: 'tok-a' },
    { slug: 'all-fail-b', token: 'tok-b' }
  ])
  const ipc = getIpcHandlers()

  // Keyring briefly unavailable: opted-in rejects with retryable message; legacy returns []; status stays clean.
  keyringUnavailable = true
  expect(
    await ipc.get('jira:listIssues')!({}, { filter: 'assigned', limit: 30, siteId: siteA.id })
  ).toEqual([])
  await expect(
    ipc.get('jira:listIssues')!(
      {},
      { filter: 'assigned', limit: 30, siteId: siteA.id, reportUnreadableSites: true }
    )
  ).rejects.toThrow(
    'Could not read the saved Jira credential. Try again, or reconnect Jira if this continues.'
  )
  await expect(
    ipc.get('jira:searchIssues')!(
      {},
      { jql: 'project = A', limit: 30, siteId: 'all', reportUnreadableSites: true }
    )
  ).rejects.toThrow(
    'Could not read the saved Jira credential. Try again, or reconnect Jira if this continues.'
  )
  const status = await getStatus()
  expect(status.credentialError).toBeUndefined()
  expect(status.sites?.every((site) => !site.accessRefused)).toBe(true)

  // All sites fail: site A returns 500, site B returns 400 -> opted-in prefers 400; legacy keeps 500.
  keyringUnavailable = false
  setJiraFetchTransport(async (url) => {
    if (url.includes('/field')) {
      return new Response(JSON.stringify([]), { status: 200 })
    }
    if (url.includes('all-fail-a.example.test')) {
      return new Response(JSON.stringify({ message: 'Server blew up' }), { status: 500 })
    }
    return new Response(
      JSON.stringify({
        errorMessages: ["The value 'BAD' does not exist for the field 'project'."]
      }),
      { status: 400 }
    )
  })
  await expect(
    ipc.get('jira:searchIssues')!({}, { jql: 'project = BAD', limit: 30, siteId: 'all' })
  ).rejects.toThrow('Error 500: Server blew up')
  await expect(
    ipc.get('jira:searchIssues')!(
      {},
      { jql: 'project = BAD', limit: 30, siteId: 'all', reportUnreadableSites: true }
    )
  ).rejects.toThrow("Error 400: The value 'BAD' does not exist for the field 'project'.")

  // No saved sites: opted-in reads reject for 'all' and omitted selection; blank search and legacy calls keep existing behavior.
  await seedSites([])
  const runtime = makeRuntime()
  const rpcGet = getRpcHandler('jira.getIssue')
  const rpcGetStream = getRpcHandler('jira.getIssueStream')

  expect(
    await ipc.get('jira:listIssues')!({}, { filter: 'assigned', limit: 30, siteId: 'all' })
  ).toEqual([])
  expect(await ipc.get('jira:listIssues')!({}, { filter: 'assigned', limit: 30 })).toEqual([])
  expect(
    await ipc.get('jira:searchIssues')!({}, { jql: '   ', limit: 30, reportUnreadableSites: true })
  ).toEqual({ items: [] })
  expect(await rpcGet(IssueKey.parse({ key: 'NONE-1', siteId: 'all' }), { runtime })).toBeNull()
  expect(await rpcGet(IssueKey.parse({ key: 'NONE-1' }), { runtime })).toBeNull()

  for (const siteSelection of [{ siteId: 'all' as const }, {}]) {
    await expect(
      ipc.get('jira:listIssues')!(
        {},
        { filter: 'assigned', limit: 30, ...siteSelection, reportUnreadableSites: true }
      )
    ).rejects.toThrow('Not connected to Jira.')
    await expect(
      ipc.get('jira:searchIssues')!(
        {},
        { jql: 'project = NONE', limit: 30, ...siteSelection, reportUnreadableSites: true }
      )
    ).rejects.toThrow('Not connected to Jira.')
    await expect(
      rpcGet(IssueKey.parse({ key: 'NONE-1', ...siteSelection, reportUnreadableSites: true }), {
        runtime
      })
    ).rejects.toThrow('Not connected to Jira.')
    await expect(
      rpcGetStream(
        IssueKey.parse({ key: 'NONE-1', ...siteSelection, reportUnreadableSites: true }),
        { runtime },
        () => {}
      )
    ).rejects.toThrow('Not connected to Jira.')
  }
})

it('distinguishes a real 404 from a failed single-issue read across getIssue and getIssueStream when opted in', async () => {
  await seedSites([
    { slug: 'det-a', token: 'tok-a' },
    { slug: 'det-b', token: 'tok-b' }
  ])
  const runtime = makeRuntime()
  const rpcGet = getRpcHandler('jira.getIssue')
  const rpcGetStream = getRpcHandler('jira.getIssueStream')

  // Site A fails with 500, site B returns 404
  setJiraFetchTransport(async (url) => {
    if (url.includes('/field')) {
      return new Response(JSON.stringify([]), { status: 200 })
    }
    if (url.includes('det-a.example.test')) {
      return new Response(JSON.stringify({ message: 'Upstream 500' }), { status: 500 })
    }
    return new Response(JSON.stringify({ errorMessages: ['Issue Does Not Exist'] }), {
      status: 404
    })
  })

  // Legacy returns null
  expect(await rpcGet(IssueKey.parse({ key: 'DET-1', siteId: 'all' }), { runtime })).toBeNull()
  // Opted-in rejects on both getIssue and getIssueStream
  await expect(
    rpcGet(IssueKey.parse({ key: 'DET-1', siteId: 'all', reportUnreadableSites: true }), {
      runtime
    })
  ).rejects.toThrow('Upstream 500')
  await expect(
    rpcGetStream(
      IssueKey.parse({ key: 'DET-1', siteId: 'all', reportUnreadableSites: true }),
      { runtime },
      () => {}
    )
  ).rejects.toThrow('Upstream 500')

  // Real 404 across both sites returns null even when opted in
  setJiraFetchTransport(async (url) => {
    if (url.includes('/field')) {
      return new Response(JSON.stringify([]), { status: 200 })
    }
    return new Response(JSON.stringify({ errorMessages: ['Issue Does Not Exist'] }), {
      status: 404
    })
  })
  expect(
    await rpcGet(IssueKey.parse({ key: 'DET-404', siteId: 'all', reportUnreadableSites: true }), {
      runtime
    })
  ).toBeNull()
})
