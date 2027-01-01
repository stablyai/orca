// Desktop shared agents are isolated to the signed-in account: restarting without a sign-out and
// signing in as another account never exposes the previous account's cached shared agents, even
// while Orca Cloud's share list fails, while same-account offline reads stay intact.
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  listSharedHostEnvironments,
  sharedHostKey
} from '#shared/remote-runtime/pairing/shared-host-keys'
import {
  newSharedBotHostEntry,
  SharedBotHostStore
} from '../bots/shared-with-me/shared-bot-host-store'
import * as relayLink from '../runtime/environments/connections/runtime-environment-relay-link'
import * as requestConnections from '../runtime/environments/connections/runtime-environment-request-connections'
import { publishRuntimeEnvironmentDiagnostics } from '../runtime/environments/status/runtime-environment-diagnostics-broadcast'
import {
  AWAY,
  diag,
  HOST_KEY,
  openAccount,
  RELAY,
  savedFile,
  createDesktopSharedHostsFixture,
  watchPublished
} from './shared-bot-hosts.test-fixture'

const EMPTY_ON = { hosts: [], sharing: true, requests: [] }
const { tempDir, registerDesktop } = createDesktopSharedHostsFixture('desktop-shared-bot-hosts-')

function markRefused(hosts: ReturnType<typeof registerDesktop>['hosts']): void {
  const share = {
    shareId: 'share-a1',
    botId: 'bot-a1',
    botName: 'Ivy',
    ownerName: 'Ada',
    hostOnline: false,
    state: 'ready' as const,
    held: [{ clientMessageId: 'msg-1', state: 'not_sent' as const }]
  }
  hosts.held.applyMine([share], 1)
}

async function seedAccountAShare(
  dir: string,
  options: { withHeldMessage?: boolean; homeWorkspaceId?: string; account?: string | null } = {}
): Promise<string> {
  const store = new SharedBotHostStore(dir)
  await store.load()
  const base = newSharedBotHostEntry({
    shareId: 'share-a1',
    botId: 'bot-a1',
    botName: 'Ivy',
    ownerName: 'Ada'
  })
  const account = options.account === undefined ? 'account-a' : options.account
  const held = options.withHeldMessage
    ? [{ clientMessageId: 'msg-1', chat: { sessionId: 'sess-1' }, text: 'hello', sentAt: 100 }]
    : []
  store.put({
    ...base,
    ...(account ? { account } : {}),
    acceptedAt: 100,
    ...(options.homeWorkspaceId ? { homeWorkspaceId: options.homeWorkspaceId } : {}),
    held,
    offer: {
      v: 1,
      botId: 'bot-a1',
      deviceId: 'device-a1',
      hostPublicKeyB64: HOST_KEY,
      relay: RELAY
    }
  })
  await store.flushed()
  return base.environmentId
}

describe('desktop shared agent account isolation', () => {
  it('hides cached shared agents of a prior account when another account signs in without sign-out and cloud fails', async () => {
    const dir = tempDir()
    const envId = await seedAccountAShare(dir, { homeWorkspaceId: 'old-home-a1' })
    const deletedHomes: string[] = []

    openAccount(dir, 'account-b', true)
    const { hosts, invoke } = registerDesktop(dir, {
      homeIds: () => ['old-home-a1'],
      deleteHome: async (id) => void deletedHomes.push(id)
    })

    expect(await invoke('sharedBotHosts:list')).toEqual(EMPTY_ON)
    expect(listSharedHostEnvironments()).toEqual([])
    expect(sharedHostKey(envId)).toBeNull()
    expect(hosts.phones.phoneShares().shares).toEqual([])

    await hosts.refresh()
    expect(await invoke('sharedBotHosts:list')).toEqual(EMPTY_ON)

    await vi.waitFor(() => expect(hosts.store.list()).toEqual([]))
    await hosts.flushed()
    expect(deletedHomes).toEqual(['old-home-a1'])
    expect(savedFile(dir)).not.toContain('share-a1')
  })

  it('retries a failed legacy home deletion on the next launch after account eviction without retaining credentials', async () => {
    const dir = tempDir()
    const sharedDir = join(dir, 'shared-agents')
    mkdirSync(sharedDir, { recursive: true })
    await seedAccountAShare(dir, { homeWorkspaceId: 'old-home-a1' })

    const launch1Attempts: string[] = []
    openAccount(dir, 'account-b', true)
    const first = registerDesktop(dir, {
      homeIds: () => ['old-home-a1'],
      deleteHome: async (id) => {
        launch1Attempts.push(id)
        throw new Error('busy')
      }
    })
    await first.hosts.ready()
    await vi.waitFor(() => {
      expect(launch1Attempts).toEqual(['old-home-a1'])
      expect(first.hosts.store.list()).toEqual([])
    })
    await first.hosts.flushed()
    first.hosts.stop()

    expect(existsSync(sharedDir)).toBe(true)
    const afterFirst = savedFile(dir)
    expect(afterFirst).not.toContain('share-a1')
    expect(afterFirst).not.toContain('secretKeyB64')
    expect(afterFirst).not.toContain('account-a')
    expect(afterFirst).toContain('old-home-a1')

    const launch2Deleted: string[] = []
    const second = registerDesktop(dir, {
      homeIds: () => ['old-home-a1'],
      deleteHome: async (id) => void launch2Deleted.push(id)
    })
    await vi.waitFor(() => expect(launch2Deleted).toEqual(['old-home-a1']))
    await second.hosts.flushed()
    expect(savedFile(dir)).not.toContain('old-home-a1')
    expect(existsSync(sharedDir)).toBe(false)
  })

  it('preserves legacy home cleanup when sharing-off onAccountSwitched evicts an entry before startup cleanup runs', async () => {
    const dir = tempDir()
    const sharedDir = join(dir, 'shared-agents')
    mkdirSync(sharedDir, { recursive: true })
    await seedAccountAShare(dir, { homeWorkspaceId: 'old-home-a1', account: null })

    openAccount(dir, 'account-a', false)
    let hasQuit = false
    const first = registerDesktop(dir, {
      homeIds: () => ['old-home-a1'],
      isFenced: () => hasQuit
    })
    await first.hosts.ready()
    openAccount(dir, null, false)
    first.notifyAccountSwitched(null)
    await vi.waitFor(() => expect(first.hosts.store.list()).toEqual([]))
    await first.hosts.flushed()
    first.hosts.stop()
    // Else the next account's sharing starts this one again, and it can remove the old home first.
    hasQuit = true

    const afterEvict = savedFile(dir)
    expect(afterEvict).not.toContain('share-a1')
    expect(afterEvict).not.toContain('secretKeyB64')
    expect(afterEvict).toContain('old-home-a1')
    expect(existsSync(sharedDir)).toBe(true)

    const deleted: string[] = []
    openAccount(dir, 'account-b', true)
    const second = registerDesktop(dir, {
      homeIds: () => ['old-home-a1'],
      deleteHome: async (id) => void deleted.push(id)
    })
    await vi.waitFor(() => expect(deleted).toEqual(['old-home-a1']))
    await second.hosts.flushed()
    expect(savedFile(dir)).not.toContain('old-home-a1')
    expect(existsSync(sharedDir)).toBe(false)
  })

  it('blocks setSidebarOrder, sendAgain, and dialHeldNow on a foreign entry before startup cleanup removes it', async () => {
    const dir = tempDir()
    const envId = await seedAccountAShare(dir, { withHeldMessage: true })
    const fullSpy = vi
      .spyOn(relayLink, 'sharedHostFull')
      .mockReturnValue({ full: false, heldMs: 0 })
    const orderArg = { environmentId: envId, sidebarOrder: 2 }
    const sendArg = { environmentId: envId, clientMessageId: 'msg-1' }

    openAccount(dir, 'account-b', true)
    const foreign = registerDesktop(dir, { isFenced: () => true, holdOk: true })
    await foreign.hosts.ready()
    expect(foreign.hosts.store.list().map((e) => e.shareId)).toEqual(['share-a1'])
    markRefused(foreign.hosts)

    expect(await foreign.invoke('sharedBotHosts:setSidebarOrder', orderArg)).toBe(false)
    expect(foreign.hosts.store.get('share-a1')?.sidebarOrder).toBeUndefined()
    expect(await foreign.invoke('sharedBotHosts:sendAgain', sendArg)).toBe(false)
    expect(foreign.holdCalls()).toBe(0)
    await foreign.invoke('sharedBotHosts:dialHeldNow', { environmentId: envId })
    expect(fullSpy).not.toHaveBeenCalled()

    openAccount(dir, 'account-a', true)
    const own = registerDesktop(dir, { isFenced: () => true, holdOk: true })
    await own.hosts.ready()
    markRefused(own.hosts)

    expect(await own.invoke('sharedBotHosts:setSidebarOrder', orderArg)).toBe(true)
    expect(own.hosts.store.get('share-a1')?.sidebarOrder).toBe(2)
    expect(await own.invoke('sharedBotHosts:sendAgain', sendArg)).toBe(true)
    expect(own.holdCalls()).toBe(1)
    await own.invoke('sharedBotHosts:dialHeldNow', { environmentId: envId })
    expect(fullSpy).toHaveBeenCalledWith(envId)
    await own.hosts.flushed()
  })

  it('keeps the place given to an agent that ended and is still shown', async () => {
    const dir = tempDir()
    let shares = [
      {
        shareId: 'team-k-a',
        botId: 'bot-a1',
        botName: 'Ivy',
        ownerName: 'Ada',
        hostOnline: true,
        state: 'ready',
        held: []
      }
    ]
    openAccount(dir, 'account-a', true)
    const { hosts, invoke } = registerDesktop(dir, {
      readShares: async () => ({ ok: true, value: { v: 1, shares } })
    })
    await hosts.refresh()
    const { environmentId } = hosts.views()[0]!
    const ownerLeft = { owner: 'Ada', team: 'Acme', bot: 'Ivy' }
    hosts.noteAnswer(environmentId, 'bots.list', {
      id: '1',
      ok: false,
      error: {
        code: 'forbidden',
        message: '',
        data: { reason: 'bot_team_paused', ownerLeft: { ...ownerLeft, endsInMs: 0 } }
      },
      _meta: { runtimeId: 'host' }
    })
    shares = []
    await hosts.refresh()
    expect(hosts.views()).toMatchObject([{ environmentId, ended: true }])

    const place = { environmentId, sidebarOrder: 2 }
    expect(await invoke('sharedBotHosts:setSidebarOrder', place)).toBe(true)
    expect(hosts.views()).toMatchObject([{ environmentId, ended: true, sidebarOrder: 2 }])
    expect(await invoke('sharedBotHosts:removeEnded', { environmentId })).toBe(true)
    expect(await invoke('sharedBotHosts:setSidebarOrder', place)).toBe(false)
  })

  it('closes the previous account connection, clears windows, and removes keys immediately on live A-to-B switch while cloud fails', async () => {
    const dir = tempDir()
    const envId = await seedAccountAShare(dir)
    const published = watchPublished()
    const closeSpy = vi.spyOn(requestConnections, 'closeRemoteRuntimeRequestConnection')

    openAccount(dir, 'account-a', true)
    const { hosts, invoke, notifyAccountSwitched } = registerDesktop(dir)
    expect(await invoke('sharedBotHosts:list')).toMatchObject({
      hosts: [{ shareId: 'share-a1', environmentId: envId }],
      sharing: true
    })
    publishRuntimeEnvironmentDiagnostics({
      environmentId: envId,
      transportGeneration: 1,
      diagnostics: diag('ready')
    })
    expect(published.at(-1)?.hosts).toMatchObject([{ shareId: 'share-a1', link: 'live' }])

    published.length = 0
    closeSpy.mockClear()
    openAccount(dir, 'account-b', true)
    notifyAccountSwitched('account-b')
    await hosts.ready()
    await hosts.flushed()

    expect(closeSpy).toHaveBeenCalledWith(envId)
    expect(published.at(-1)?.hosts).toEqual([])
    expect(await invoke('sharedBotHosts:list')).toEqual(EMPTY_ON)
    const saved = savedFile(dir)
    expect(saved).not.toContain('share-a1')
    expect(saved).not.toContain('secretKeyB64')
  })

  it('keeps cached shared agents for the same signed-in account while cloud fails', async () => {
    const dir = tempDir()
    const envId = await seedAccountAShare(dir)
    const expected = { hosts: [{ shareId: 'share-a1', environmentId: envId }], sharing: true }

    openAccount(dir, 'account-a', true)
    const { hosts, invoke } = registerDesktop(dir)
    expect(await invoke('sharedBotHosts:list')).toMatchObject(expected)
    expect(listSharedHostEnvironments().map((env) => env.id)).toEqual([envId])
    await hosts.refresh()
    expect(await invoke('sharedBotHosts:list')).toMatchObject(expected)
  })

  it('shows nothing and preserves cached file when no account is signed in, keeps it on same-account sign-in, and wipes on sign-out', async () => {
    const dir = tempDir()
    const envId = await seedAccountAShare(dir)

    openAccount(dir, null)
    const { hosts, invoke, notifyAccountSwitched } = registerDesktop(dir)
    expect(await invoke('sharedBotHosts:list')).toEqual({ hosts: [], sharing: false, requests: [] })
    await hosts.flushed()
    expect(savedFile(dir)).toContain('share-a1')

    openAccount(dir, 'account-a', true)
    notifyAccountSwitched('account-a')
    await hosts.settled()
    await hosts.flushed()
    expect(await invoke('sharedBotHosts:list')).toMatchObject({
      hosts: [{ shareId: 'share-a1', environmentId: envId }],
      sharing: true
    })

    openAccount(dir, null)
    notifyAccountSwitched(null)
    await hosts.settled()
    await hosts.flushed()
    expect(savedFile(dir)).not.toContain('share-a1')
  })

  it('clears pending invitations on A-to-B switch under 503 and blocks accept and decline', async () => {
    const dir = tempDir()
    const published = watchPublished()
    const invite = {
      shareId: 'share-inv-a1',
      botId: 'bot-inv-a1',
      botName: 'Nova',
      ownerName: 'Ada',
      hostOnline: false,
      state: 'needs-accept',
      held: []
    }
    let readResult: unknown = { ok: true, value: { v: 1, shares: [invite] } }
    openAccount(dir, 'account-a', true)
    const { hosts, invoke, holdCalls, notifyAccountSwitched } = registerDesktop(dir, {
      readShares: async () => readResult
    })
    await hosts.refresh()
    expect(await invoke('sharedBotHosts:list')).toMatchObject({
      requests: [{ shareId: 'share-inv-a1', botName: 'Nova' }]
    })

    readResult = AWAY
    published.length = 0
    openAccount(dir, 'account-b', true)
    expect(await invoke('sharedBotHosts:list')).toMatchObject({ requests: [] })
    expect(await invoke('sharedBotHosts:accept', { shareId: 'share-inv-a1' })).toBe(false)
    expect(await invoke('sharedBotHosts:decline', { shareId: 'share-inv-a1' })).toBe(false)

    notifyAccountSwitched('account-b')
    await hosts.settled()
    expect(published.at(-1)?.requests).toEqual([])
    expect(await invoke('sharedBotHosts:list')).toEqual(EMPTY_ON)
    expect(hosts.phones.phoneShares().requests).toEqual([])
    expect(await invoke('sharedBotHosts:accept', { shareId: 'share-inv-a1' })).toBe(false)
    expect(await invoke('sharedBotHosts:decline', { shareId: 'share-inv-a1' })).toBe(false)
    expect(holdCalls()).toBe(0)
  })

  it('does not resurrect a removed account share when an in-flight sendAgain completes after switching accounts', async () => {
    const dir = tempDir()
    const envId = await seedAccountAShare(dir, { withHeldMessage: true })
    let resolveHold: ((value: unknown) => void) | null = null
    openAccount(dir, 'account-a', true)
    const { hosts, invoke, notifyAccountSwitched } = registerDesktop(dir, {
      call: () => new Promise((resolve) => (resolveHold = resolve))
    })
    await hosts.ready()
    markRefused(hosts)

    const retrying = invoke('sharedBotHosts:sendAgain', {
      environmentId: envId,
      clientMessageId: 'msg-1'
    })
    await vi.waitFor(() => expect(resolveHold).not.toBeNull())
    openAccount(dir, 'account-b', true)
    notifyAccountSwitched('account-b')
    await hosts.settled()
    await hosts.flushed()
    expect(hosts.store.list()).toEqual([])

    resolveHold!({ ok: true, value: { status: 'held' } })
    expect(await retrying).toBe(false)
    await hosts.flushed()
    expect(hosts.store.list()).toEqual([])
    const saved = savedFile(dir)
    expect(saved).not.toContain('share-a1')
    expect(saved).not.toContain('secretKeyB64')
  })
})
