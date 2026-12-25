// A teammate with the workspace tier (here by the dev-only switch on a paired desktop) opens pages on
// their own computer, and nothing they call reaches the host's window.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { OrcaRuntimeService } from '../../orca-runtime'
import { z } from 'zod'
import { RpcDispatcher } from '../dispatcher'
import { defineMethod, type RpcAnyMethodDeclaration } from '../core'
import { loadAllRpcMethods } from '../methods/rpc-method-registry'
import { callerScopeOf } from '../server/pairing/device-principal'
import { reachesHostWindow } from '../../../bots/team-share/teammate-rules'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'

const ALL_RPC_METHODS = await loadAllRpcMethods()

const callerOf = (runtime: OrcaRuntimeService) => ({
  pageDeviceOf: (page: string) => {
    const registered = getRuntimeBrowserPageRegistry(runtime).getPage(page)
    return registered ? (registered.pairedDeviceId ?? null) : undefined
  }
})

let dispatcher: RpcDispatcher
const ran: string[] = []

const clientPage = (browserPageId: string, pairedDeviceId: string) => ({
  browserPageId,
  workspaceId: 'wt',
  browserProfileId: 'default',
  executionHostKey: 'native',
  placement: {
    kind: 'client' as const,
    browserHostClientId: `${pairedDeviceId}-host`,
    browserHostGeneration: 1,
    pageHostGeneration: 1
  },
  pairedDeviceId,
  url: 'https://example.com',
  loading: false,
  active: false
})

beforeEach(() => {
  vi.stubEnv('ORCA_TEST_PAIRED_DEVICE_AS_TEAMMATE', '1')
  const runtime = new OrcaRuntimeService()
  const pages = getRuntimeBrowserPageRegistry(runtime)
  const ownPage = pages.publishClientPage(clientPage('own-page', 'desk-b'))
  const ownerPage = pages.publishClientPage(clientPage('owners-page', 'desk-owner'))
  pages.popups.upsert('own-page', ownPage.placement, {
    browserPageId: 'popup-101',
    url: 'https://example.com/own-popup',
    title: 'Own Popup',
    loading: false,
    revision: 1
  })
  pages.popups.upsert('owners-page', ownerPage.placement, {
    browserPageId: 'popup-202',
    url: 'https://example.com/owner-popup',
    title: 'Owner Popup',
    loading: false,
    revision: 1
  })
  // Orchestration methods keep their own access check; none of these cases needs one.
  const methods: RpcAnyMethodDeclaration[] = ALL_RPC_METHODS.filter(
    (method) => !method.name.startsWith('orchestration.')
  )
  methods.push(
    defineMethod({
      name: 'test.unclassified',
      permission: 'workspace',
      share: 'not-shared',
      params: z.object({}),
      handler: () => ({})
    })
  )
  // Real names, permissions, shares and param schemas; handlers that only say they ran.
  dispatcher = new RpcDispatcher({
    runtime,
    methods: methods.map((method): RpcAnyMethodDeclaration => ({
      ...method,
      handler: () => {
        ran.push(method.name)
        return { ran: true }
      }
    }))
  })
})

afterEach(() => {
  installFakeAppEnvironment()
  vi.unstubAllEnvs()
  ran.length = 0
})

const DESK_B = {
  deviceId: 'desk-b',
  name: 'Desk B',
  scope: 'runtime',
  pairedAt: 0,
  lastSeenAt: 0
} as const

const asPairedDesktop = (method: string, params: unknown) =>
  dispatcher.dispatch(
    { id: 'r1', authToken: '', method, params },
    {
      callerScope: callerScopeOf(DESK_B),
      pairedDeviceId: 'desk-b',
      clientKind: 'runtime'
    }
  )

const HOST_WINDOW_REFUSED = { error: { message: expect.stringContaining('their own computer') } }

const CLIENT_PLACEMENT = { kind: 'client', browserHostClientId: 'desk-b-host' }

it('opens a page on the teammate’s own computer, never on the host’s window', async () => {
  const own = await asPairedDesktop('browser.tabCreate', {
    url: 'https://example.com',
    placement: CLIENT_PLACEMENT,
    navigation: 'caller'
  })
  // Past the host-window check, the tier's own check may still refuse a workspace not the agent's.
  expect(own).not.toMatchObject(HOST_WINDOW_REFUSED)
  for (const [method, params] of [
    ['browser.tabCreate', { url: 'https://example.com' }],
    ['browser.tabCreate', { url: 'https://example.com', placement: { kind: 'server' } }],
    ['browser.tabCreate', { placement: CLIENT_PLACEMENT, navigation: 'all' }],
    // Outside their own list, a page selected for everyone moves the owner's window.
    ['browser.tabCreate', { placement: CLIENT_PLACEMENT, activate: true }],
    // Their own page alone: a clone of no page, or another computer's, is the host's.
    ['browser.tabProfileClone', { profileId: 'p' }],
    ['browser.tabProfileClone', { profileId: 'p', page: 'owners-page' }],
    ['session.tabs.activate', { worktree: 'id:wt', tabId: 't', navigation: 'host' }],
    ['terminal.focus', { terminal: 't', navigation: 'host' }],
    // Pageless commands fall back to the host's active tab; another computer's page isn't theirs.
    ['browser.goto', { url: 'https://example.com' }],
    ['browser.goto', { url: 'https://example.com', page: 'owners-page' }],
    ['browser.tabClose', { page: 'owners-page' }],
    ['browser.tabSwitch', { page: 'own-page', focus: true }],
    // Any navigation but the caller's moves someone else's screen.
    ['files.open', { worktree: 'id:wt', relativePath: 'a.ts', navigation: 'clients' }],
    ['session.tabs.activate', { worktree: 'id:wt', tabId: 't', navigation: 'clients' }],
    // A pane-only split names the window's own pane.
    ['terminal.split', { pane: { worktreeId: 'wt', tabId: 't', leafId: 'l' } }],
    ['agentSession.reveal', { sessionId: '00000000-0000-4000-8000-000000000001' }],
    ['worktree.create', { repo: 'id:r', name: 'n', activate: true }],
    // Running its hooks activates the new workspace as `activate` does.
    ['worktree.create', { repo: 'id:r', name: 'n', runHooks: true }]
  ] as const) {
    const refused = await asPairedDesktop(method, params)
    expect(refused, `${method} ${JSON.stringify(params)}`).toMatchObject({
      ok: false,
      error: { code: 'forbidden', message: expect.stringContaining('their own computer') }
    })
  }
  expect(ran.filter((method) => method !== 'browser.tabCreate')).toEqual([])
})

it('streams and drives a named host page, mounted or unmounted, and refuses other devices or pageless calls', () => {
  const runtime = new OrcaRuntimeService()
  getRuntimeBrowserPageRegistry(runtime).publishClientPage(clientPage('own-page', 'desk-b'))
  getRuntimeBrowserPageRegistry(runtime).publishClientPage(clientPage('owners-page', 'desk-owner'))
  const caller = {
    ...callerOf(runtime),
    pairedDeviceId: 'desk-b'
  }
  const reaches = (method: string, params: unknown) => reachesHostWindow(method, params, caller)
  for (const method of [
    'browser.screencast',
    'browser.click',
    'browser.goto',
    'browser.tabClose'
  ]) {
    expect(reaches(method, { page: 'shown' }), method).toBe(false)
    // Unmounted host pages wake hidden via ensureBrowserPageActive without changing host focus.
    expect(reaches(method, { page: 'asleep' }), method).toBe(false)
    expect(reaches(method, { page: 'own-page' }), method).toBe(false)
    // Another person's computer's page or the host's pageless active tab stays refused.
    expect(reaches(method, { page: 'owners-page' }), method).toBe(true)
    expect(reaches(method, {}), method).toBe(true)
  }
  // The host's clipboard is the owner's computer's.
  expect(reaches('browser.clipboardRead', { page: 'shown' })).toBe(true)
  expect(reaches('browser.clipboardRead', { page: 'asleep' })).toBe(true)
  expect(reaches('browser.clipboardRead', { page: 'own-page' })).toBe(false)
})

it('opens a file in a shared list beside the owner’s tabs, moving no screen but the caller’s', () => {
  const caller = callerOf(new OrcaRuntimeService())
  expect(reachesHostWindow('files.open', { worktree: 'id:wt', relativePath: 'a.ts' }, caller)).toBe(
    false
  )
})

it('drives only pages on the teammate’s own computer', async () => {
  for (const [method, params] of [
    ['browser.goto', { url: 'https://example.com', page: 'own-page' }],
    ['browser.tabSwitch', { page: 'own-page' }],
    ['browser.tabClose', { page: 'own-page' }]
  ] as const) {
    // Admitted: past the fence, a real check may still answer (goto needs a live page host).
    expect(await asPairedDesktop(method, params), method).not.toMatchObject(HOST_WINDOW_REFUSED)
  }
})

it('lets a call that moves only the teammate’s own screen past the host-window check', async () => {
  // Past it, the tier's own check refuses a workspace that isn't the agent's.
  const activated = await asPairedDesktop('session.tabs.activate', {
    worktree: 'id:wt',
    tabId: 't',
    navigation: 'caller'
  })
  expect(activated).not.toMatchObject({
    error: { message: expect.stringContaining('their own computer') }
  })
})

it('leaves the tier’s refusals of the host’s own screen in place', async () => {
  for (const [method, params] of [
    ['browser.screencast.reclaimForDesktop', { browserPageId: 'owners-page', all: true }],
    ['ui.set', { sidebarOpen: false }],
    ['settings.update', { key: 'x', value: 1 }],
    ['test.unclassified', {}]
  ] as const) {
    expect(await asPairedDesktop(method, params), method).toMatchObject({
      ok: false,
      error: { code: 'forbidden' }
    })
  }
  expect(ran).toEqual([])
  // The host-window check refuses an unclassified method on its own too, for either tier.
  expect(reachesHostWindow('test.unclassified', {}, callerOf(new OrcaRuntimeService()))).toBe(true)
})

it('admits a teammate’s emulator attach, which streams to their own tab and opens nothing on the host', async () => {
  // Its attach sends the host's window no tab and no focus (teammate-emulator-stream.test.ts).
  expect(
    await asPairedDesktop('emulator.attach', { worktree: 'id:wt', focus: true })
  ).toMatchObject({ ok: true })
  expect(ran).toEqual(['emulator.attach'])
  // Naming another screen still moves it, so the fence refuses that as for any method.
  expect(
    reachesHostWindow(
      'emulator.attach',
      { worktree: 'id:wt', navigation: 'host' },
      callerOf(new OrcaRuntimeService())
    )
  ).toBe(true)
})

it('is never a teammate in a shipped build, whatever the switch says', () => {
  installFakeAppEnvironment({ isPackaged: () => true })
  expect(callerScopeOf(DESK_B)).toMatchObject({ kind: 'runtime-paired' })
})

it('reads each param on its own, and matches no page to a caller without a device', () => {
  const runtime = new OrcaRuntimeService()
  // A same-named key of another shape (agent.launch's placement) must not hide `navigation`.
  expect(
    reachesHostWindow(
      'session.tabs.activate',
      { worktree: 'id:wt', tabId: 't', navigation: 'host', placement: { groupId: 'g' } },
      callerOf(runtime)
    )
  ).toBe(true)
  const { pairedDeviceId: _, ...anonymous } = clientPage('anonymous-page', 'unused')
  getRuntimeBrowserPageRegistry(runtime).publishClientPage(anonymous)
  expect(reachesHostWindow('browser.goto', { page: 'anonymous-page' }, callerOf(runtime))).toBe(
    true
  )
})

it('blocks a teammate from reaching the owner’s client-hosted popup while permitting their own popup', async () => {
  expect(
    await asPairedDesktop('browser.goto', { url: 'https://example.com', page: 'popup-202' })
  ).toMatchObject(HOST_WINDOW_REFUSED)
  expect(await asPairedDesktop('browser.tabClose', { page: 'popup-202' })).toMatchObject(
    HOST_WINDOW_REFUSED
  )
  expect(ran).toEqual([])
  // Admitted past the host-window fence (identical to own-page).
  expect(
    await asPairedDesktop('browser.goto', { url: 'https://example.com', page: 'popup-101' })
  ).not.toMatchObject(HOST_WINDOW_REFUSED)
  expect(await asPairedDesktop('browser.tabClose', { page: 'popup-101' })).not.toMatchObject(
    HOST_WINDOW_REFUSED
  )
})
