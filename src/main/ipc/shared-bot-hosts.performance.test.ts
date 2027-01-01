// Performance contracts for PR #97052 desktop shared-agent account isolation:
// 1. rpcMissAccountChecks: 0 account checks on unrelated RPC misses at N=100 and N=1,000.
// 2. listProfileResolutions: 0 profile-index resolutions when enumerating N=100 and N=1,000 offered shares.
// 3. cleanupIdVisits: <= N entry visits locating foreign connections during leaveOtherAccounts at N=100 and N=1,000.
// 4. liveSwitchFanout: 0 intermediate publications/refreshes and 0 unrelated close-diagnostics link deliveries during leaveOtherAccounts across N=100 and N=1,000 live links under 503.
// 5. pendingHomeCleanupWrites: 0 store writes when empty or all deletions fail; 1 store write total for N=100 and N=1,000 cleared pending homes while preserving failed and concurrently added IDs.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  listSharedHostEnvironments,
  sharedHostKey
} from '#shared/remote-runtime/pairing/shared-host-keys'
import * as secureFileAsyncWrite from '#shared/secure-storage/secure-file-async-write'
import * as profileIndexStore from '../orca-profiles/profile-index-store'
import { removeOldSharedBotHomes } from '../bots/shared-with-me/shared-bot-home-cleanup'
import {
  SHARED_BOT_HOSTS_FILENAME,
  SharedBotHostStore,
  type SharedBotHostEntry
} from '../bots/shared-with-me/shared-bot-host-store'
import { setSharedBotHostSidebarOrder } from '../bots/shared-with-me/shared-bot-mine-apply'
import {
  answerSharedHostFirst,
  sharedHostEndedAnswer
} from '../bots/shared-with-me/runtime-environment-shared-hosts'
import * as requestConnections from '../runtime/environments/connections/runtime-environment-request-connections'
import * as diagnosticsBroadcast from '../runtime/environments/status/runtime-environment-diagnostics-broadcast'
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

const DEVICE_KEY = { publicKeyB64: 'device-pub', secretKeyB64: 'device-sec' }
const SEAL_KEY = { publicKeyB64: 'seal-pub', secretKeyB64: 'seal-sec' }
const { tempDir, cleanups, registerDesktop } =
  createDesktopSharedHostsFixture('shared-bot-hosts-perf-')

function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

function spyProp<K extends 'account' | 'shareId'>(
  entries: readonly SharedBotHostEntry[],
  key: K,
  onRead: () => void
): void {
  for (const entry of entries) {
    const value = entry[key]
    Object.defineProperty(entry, key, {
      get: () => {
        onRead()
        return value
      },
      enumerable: true,
      configurable: true
    })
  }
}

function trackCleanupPhase(store: SharedBotHostStore): () => boolean {
  let active = false
  const origKept = store.keptForOthers.bind(store)
  vi.spyOn(store, 'keptForOthers').mockImplementation((account) => {
    const result = origKept(account)
    active = true
    return result
  })
  const origRemove = store.remove.bind(store)
  vi.spyOn(store, 'remove').mockImplementation((ids) => {
    active = false
    origRemove(ids)
  })
  return () => active
}

function makeShareEntry(index: number, account: string | undefined): SharedBotHostEntry {
  const shareId = `share-${index}`
  return {
    shareId,
    ...(account !== undefined ? { account } : {}),
    environmentId: `shared-bot-${shareId}`,
    botId: `bot-${index}`,
    botName: `Agent ${index}`,
    ownerName: 'Ada',
    deviceKey: DEVICE_KEY,
    sealKey: SEAL_KEY,
    acceptedAt: 100,
    held: [],
    phones: [],
    offer: {
      v: 1,
      botId: `bot-${index}`,
      deviceId: `device-${index}`,
      hostPublicKeyB64: HOST_KEY,
      relay: RELAY
    }
  }
}

function seedSharesFile(dir: string, shares: unknown[], pendingHomeWorkspaceIds?: string[]): void {
  writeFileSync(
    join(dir, SHARED_BOT_HOSTS_FILENAME),
    JSON.stringify({
      v: 1,
      shares,
      declined: [],
      ...(pendingHomeWorkspaceIds ? { pendingHomeWorkspaceIds } : {})
    })
  )
}

describe('desktop shared hosts scale contracts', () => {
  it.each([100, 1_000])(
    'rpcMissAccountChecks stays 0 for unrelated RPCs with %i cached shares (with positive and switched-account controls)',
    async (count) => {
      const dir = tempDir()
      seedSharesFile(
        dir,
        Array.from({ length: count }, (_, i) => makeShareEntry(i, 'account-a'))
      )
      openAccount(dir, 'account-a', true)
      const { hosts } = registerDesktop(dir, { isFenced: () => true })
      await hosts.ready()

      let accountChecks = 0
      spyProp(hosts.store.list(), 'account', () => (accountChecks += 1))
      const rpcOk = {
        id: 'rpc-1',
        ok: true as const,
        result: { ok: true },
        _meta: { runtimeId: 'remote' }
      }
      const send = vi.fn(async () => rpcOk)

      accountChecks = 0
      expect(
        await answerSharedHostFirst('unrelated-paired-host', 'agentSession.send', {}, send)
      ).toEqual(rpcOk)
      expect(await sharedHostEndedAnswer('unrelated-paired-host', 'agentSession.send')).toBeNull()
      expect(setSharedBotHostSidebarOrder(hosts.store, 'unrelated-paired-host', 5)).toBeNull()
      expect(accountChecks).toBe(0)

      accountChecks = 0
      await answerSharedHostFirst('shared-bot-share-0', 'agentSession.send', {}, send)
      expect(accountChecks).toBe(1)

      openAccount(dir, 'account-b', true)
      accountChecks = 0
      expect(await hosts.sendAgain('shared-bot-share-0', 'msg-1')).toBe(false)
      expect(accountChecks).toBe(1)

      accountChecks = 0
      await answerSharedHostFirst('unrelated-paired-host', 'agentSession.send', {}, send)
      expect(accountChecks).toBe(0)
    }
  )

  it.each([100, 1_000])(
    'listProfileResolutions stays 0 when enumerating %i offered shares (with positive and switched-account controls)',
    async (count) => {
      const dir = tempDir()
      seedSharesFile(
        dir,
        Array.from({ length: count }, (_, i) => makeShareEntry(i, 'account-a'))
      )
      const profileSpy = vi.spyOn(profileIndexStore, 'ensureActiveOrcaProfile')

      openAccount(dir, 'account-a', true)
      const { hosts, signedInAccountCalls } = registerDesktop(dir, { isFenced: () => true })
      await hosts.ready()

      profileSpy.mockClear()
      const envs = listSharedHostEnvironments()
      expect(envs).toHaveLength(count)
      expect(envs.every((env) => sharedHostKey(env.id) !== null)).toBe(true)
      expect(profileSpy.mock.calls.length + signedInAccountCalls()).toBe(0)

      openAccount(dir, 'account-b', true)
      expect(listSharedHostEnvironments()).toEqual([])
      expect(sharedHostKey('shared-bot-share-0')).toBeNull()
      expect(profileSpy.mock.calls.length + signedInAccountCalls()).toBe(0)
    }
  )

  it.each([100, 1_000])(
    'cleanupIdVisits stays <= %i during leaveOtherAccounts while closing each foreign connection once and preserving survivors',
    async (count) => {
      const dir = tempDir()
      const foreignCount = count - 2
      seedSharesFile(dir, [
        ...Array.from({ length: foreignCount }, (_, i) => makeShareEntry(i, 'account-a')),
        makeShareEntry(foreignCount, 'account-b'),
        makeShareEntry(foreignCount + 1, undefined),
        { shareId: 'share-unread-foreign', account: 'account-a', futureOnly: true }
      ])

      openAccount(dir, 'account-b', true)
      const { hosts } = registerDesktop(dir, { isFenced: () => true })
      await hosts.ready()
      expect(hosts.store.list()).toHaveLength(count)

      const closedEnvs: string[] = []
      vi.spyOn(requestConnections, 'closeRemoteRuntimeRequestConnection').mockImplementation(
        (envId) => closedEnvs.push(envId)
      )
      const locating = trackCleanupPhase(hosts.store)
      let cleanupIdVisits = 0
      spyProp(hosts.store.list(), 'shareId', () => {
        if (locating()) {
          cleanupIdVisits += 1
        }
      })

      await hosts.leaveOtherAccounts('account-b')
      await hosts.flushed()

      expect(cleanupIdVisits).toBeLessThanOrEqual(count)
      expect(closedEnvs).toHaveLength(foreignCount)
      expect(new Set(closedEnvs).size).toBe(foreignCount)
      expect(closedEnvs).not.toContain(`shared-bot-share-${foreignCount}`)
      expect(closedEnvs).not.toContain(`shared-bot-share-${foreignCount + 1}`)
      expect(hosts.store.list().map((entry) => entry.shareId)).toEqual([
        `share-${foreignCount}`,
        `share-${foreignCount + 1}`
      ])
      const saved = savedFile(dir)
      expect(saved).not.toContain('share-unread-foreign')
      expect(saved).toContain(`share-${foreignCount}`)
      expect(saved).toContain(`share-${foreignCount + 1}`)
    }
  )

  it.each([100, 1_000])(
    'liveSwitchFanout emits 0 intermediate publications and 1 owner update/refresh across %i live links under 503, then recovers cleanly',
    async (count) => {
      const dir = tempDir()
      seedSharesFile(
        dir,
        Array.from({ length: count }, (_, i) => makeShareEntry(i, 'account-a'))
      )
      const openEnvs = new Set(Array.from({ length: count }, (_, i) => `shared-bot-share-${i}`))
      vi.spyOn(requestConnections, 'getRemoteRuntimeSharedControlDiagnostics').mockImplementation(
        (envId) => (openEnvs.has(envId) ? diag('ready') : null)
      )
      const observedClosedEnvs: string[] = []
      cleanups.push(
        diagnosticsBroadcast.onRuntimeEnvironmentDiagnostics((event) => {
          if (event.diagnostics.state === 'closed') {
            observedClosedEnvs.push(event.environmentId)
          }
        })
      )
      let linkDiagnosticsCalls = 0
      const origOnDiagnostics = diagnosticsBroadcast.onRuntimeEnvironmentDiagnostics
      vi.spyOn(diagnosticsBroadcast, 'onRuntimeEnvironmentDiagnostics').mockImplementation(
        (listener) =>
          origOnDiagnostics((event) => {
            linkDiagnosticsCalls += 1
            listener(event)
          })
      )

      const closedEnvs: string[] = []
      vi.spyOn(requestConnections, 'closeRemoteRuntimeRequestConnection').mockImplementation(
        (envId) => {
          closedEnvs.push(envId)
          if (openEnvs.delete(envId)) {
            diagnosticsBroadcast.publishRuntimeEnvironmentDiagnostics({
              environmentId: envId,
              transportGeneration: 1,
              diagnostics: diag('closed', 1_000)
            })
          }
        }
      )

      let inTeardown = () => false
      let teardownPublications = 0
      const published = watchPublished(() => {
        if (inTeardown()) {
          teardownPublications += 1
        }
      })

      const initialReadStarted = deferred()
      let readSharesImpl: () => Promise<unknown> = async () => (initialReadStarted.resolve(), AWAY)

      openAccount(dir, 'account-a', true)
      const { hosts, notifyAccountSwitched } = registerDesktop(dir, {
        readShares: () => readSharesImpl()
      })
      await initialReadStarted.promise
      await hosts.refresh()

      const beforeSwitch = hosts.state()
      expect(beforeSwitch.hosts).toHaveLength(count)
      expect(beforeSwitch.hosts.every((host) => host.link === 'live')).toBe(true)

      inTeardown = trackCleanupPhase(hosts.store)
      let teardownAccountChecks = 0
      spyProp(hosts.store.list(), 'account', () => {
        if (inTeardown()) {
          teardownAccountChecks += 1
        }
      })
      let refreshRequests = 0
      let teardownRefreshes = 0
      const origRefresh = hosts.refresh.bind(hosts)
      vi.spyOn(hosts, 'refresh').mockImplementation(() => {
        refreshRequests += 1
        if (inTeardown()) {
          teardownRefreshes += 1
        }
        return origRefresh()
      })

      const postSwitchReadStarted = deferred()
      const postSwitchRead = deferred<unknown>()
      readSharesImpl = () => (postSwitchReadStarted.resolve(), postSwitchRead.promise)
      published.length = closedEnvs.length = observedClosedEnvs.length = linkDiagnosticsCalls = 0

      openAccount(dir, 'account-b', true)
      notifyAccountSwitched('account-b')
      await postSwitchReadStarted.promise

      expect(teardownPublications).toBe(0)
      expect(teardownRefreshes).toBe(0)
      expect(teardownAccountChecks).toBe(0)
      expect(linkDiagnosticsCalls).toBe(0)
      expect(observedClosedEnvs).toEqual(closedEnvs)
      expect(published).toEqual([{ hosts: [], sharing: true, requests: [] }])
      expect(refreshRequests).toBe(1)
      expect(closedEnvs).toHaveLength(count)
      expect(new Set(closedEnvs).size).toBe(count)
      expect(hosts.store.list()).toEqual([])
      expect(listSharedHostEnvironments()).toEqual([])
      expect(sharedHostKey('shared-bot-share-0')).toBeNull()
      expect(hosts.phones.phoneShares()).toEqual({ shares: [], requests: [] })

      diagnosticsBroadcast.publishRuntimeEnvironmentDiagnostics({
        environmentId: 'shared-bot-share-0',
        transportGeneration: 2,
        diagnostics: diag('ready', 2_000)
      })
      expect(published).toHaveLength(1)

      postSwitchRead.resolve(AWAY)
      await hosts.settled()
      await hosts.flushed()
      const saved = savedFile(dir)
      expect(saved).not.toContain('share-0')
      expect(saved).not.toContain('secretKeyB64')
      expect(hosts.state()).toEqual({ hosts: [], sharing: true, requests: [] })

      const shareB = {
        shareId: 'share-b1',
        botId: 'bot-b1',
        botName: 'Nova',
        ownerName: 'Bea',
        hostOnline: false,
        state: 'ready',
        held: []
      }
      readSharesImpl = async () => ({ ok: true, value: { shares: [shareB] } })
      await hosts.refresh()
      await hosts.flushed()

      expect(hosts.state().hosts).toMatchObject([{ shareId: 'share-b1', botName: 'Nova' }])
      expect(hosts.store.list().map((e) => ({ shareId: e.shareId, account: e.account }))).toEqual([
        { shareId: 'share-b1', account: 'account-b' }
      ])
      linkDiagnosticsCalls = 0
      diagnosticsBroadcast.publishRuntimeEnvironmentDiagnostics({
        environmentId: 'shared-bot-share-b1',
        transportGeneration: 1,
        diagnostics: diag('ready', 3_000)
      })
      expect(linkDiagnosticsCalls).toBe(1)
      expect(published.at(-1)?.hosts).toMatchObject([{ shareId: 'share-b1', link: 'live' }])
    }
  )

  it.each([100, 1_000])(
    'pendingHomeCleanupWrites stays 0 when empty/all-fail and 1 when draining %i pending homes while preserving failed and concurrent IDs',
    async (count) => {
      const writeSpy = vi.spyOn(secureFileAsyncWrite, 'writeSecureFileAsync')
      const drain = async (
        shares: unknown[],
        pending: string[] | undefined,
        folderIds: string[] = [],
        deleteFolderWorkspace: (
          id: string,
          store: SharedBotHostStore
        ) => Promise<void> = async () => {}
      ) => {
        const dir = tempDir()
        seedSharesFile(dir, shares, pending)
        const store = new SharedBotHostStore(dir)
        await store.load()
        await removeOldSharedBotHomes({
          userDataPath: dir,
          store,
          folderWorkspaceIds: () => folderIds,
          deleteFolderWorkspace: (id) => deleteFolderWorkspace(id, store)
        })
        await store.flushed()
        return { dir, store }
      }

      await drain([makeShareEntry(0, 'account-a')], undefined)
      expect(writeSpy).toHaveBeenCalledTimes(0)

      const allFail = await drain(
        [makeShareEntry(0, 'account-a')],
        ['ws-fail-0', 'ws-fail-1'],
        ['ws-fail-0', 'ws-fail-1'],
        async () => {
          throw new Error('busy')
        }
      )
      expect(writeSpy).toHaveBeenCalledTimes(0)
      expect(allFail.store.pendingHomeWorkspaceIds()).toEqual(['ws-fail-0', 'ws-fail-1'])

      const pendingIds = Array.from({ length: count }, (_, i) => `ws-pending-${i}`)
      const absent = await drain([makeShareEntry(0, 'account-a')], pendingIds)
      expect(writeSpy).toHaveBeenCalledTimes(1)
      expect(absent.store.pendingHomeWorkspaceIds()).toEqual([])
      expect(savedFile(absent.dir)).not.toContain('pendingHomeWorkspaceIds')

      writeSpy.mockClear()
      const mixed = await drain(
        [
          makeShareEntry(0, 'account-a'),
          { ...makeShareEntry(1, 'account-b'), homeWorkspaceId: 'ws-concurrent' }
        ],
        [...pendingIds, 'ws-keep-failed'],
        ['ws-pending-0', 'ws-keep-failed'],
        async (id, store) => {
          if (id === 'ws-keep-failed') {
            throw new Error('busy')
          }
          store.remove(new Set(['share-1']))
        }
      )
      // 1 write from the concurrent store.remove plus 1 batched cleanup write (not count + 1).
      expect(writeSpy).toHaveBeenCalledTimes(2)
      expect(mixed.store.pendingHomeWorkspaceIds()).toEqual(['ws-keep-failed', 'ws-concurrent'])
      const saved = savedFile(mixed.dir)
      expect(saved).toContain('ws-keep-failed')
      expect(saved).toContain('ws-concurrent')
      expect(saved).not.toContain('ws-pending-0')
    }
  )
})
