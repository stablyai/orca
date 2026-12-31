// Performance contracts for PR #97052 desktop shared-agent account isolation:
// 1. rpcMissAccountChecks: 0 account checks on unrelated RPC misses at N=100 and N=1,000.
// 2. listProfileResolutions: 0 profile-index resolutions when enumerating N=100 and N=1,000 offered shares.
// 3. cleanupIdVisits: <= N entry visits locating foreign connections during leaveOtherAccounts at N=100 and N=1,000.
// 4. liveSwitchFanout: 0 intermediate publications/refreshes and 0 unrelated close-diagnostics link deliveries during leaveOtherAccounts across N=100 and N=1,000 live links under 503.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SharedBotHostsState } from '#shared/bots/shared-with-me/shared-bot-hosts'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '#shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import { ORCA_CLOUD_TEAM_SHARING_FLAG } from '#shared/orca-profiles/orca-cloud-capabilities'
import { createDefaultLocalOrcaProfile } from '#shared/orca-profiles/orca-profiles'
import {
  listSharedHostEnvironments,
  setSharedHosts,
  sharedHostKey
} from '#shared/remote-runtime/pairing/shared-host-keys'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import * as profileIndexStore from '../orca-profiles/profile-index-store'
import {
  SHARED_BOT_HOSTS_FILENAME,
  type SharedBotHostEntry
} from '../bots/shared-with-me/shared-bot-host-store'
import { setSharedBotHostSidebarOrder } from '../bots/shared-with-me/shared-bot-mine-apply'
import {
  answerSharedHostFirst,
  setSharedHostsOwner,
  sharedHostEndedAnswer
} from '../bots/shared-with-me/runtime-environment-shared-hosts'
import * as requestConnections from '../runtime/environments/connections/runtime-environment-request-connections'
import {
  onRuntimeEnvironmentDiagnostics,
  publishRuntimeEnvironmentDiagnostics
} from '../runtime/environments/status/runtime-environment-diagnostics-broadcast'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import { registerSharedBotHostsHandlers } from './shared-bot-hosts'

const mockWindows: {
  webContents: {
    isDestroyed: () => boolean
    send: (channel: string, payload: SharedBotHostsState) => void
  }
}[] = []
vi.mock('electron', () => ({
  ipcMain: {
    handle: () => {},
    removeHandler: () => {}
  },
  BrowserWindow: { getAllWindows: () => mockWindows }
}))

const AWAY = { ok: false, status: 503, error: 'unavailable', retryAfterMs: null } as const
const HOST_KEY = Buffer.from(NODE_PAIRED_E2EE_PRIMITIVES.generateKeyPair().publicKey).toString(
  'base64'
)
const DEVICE_KEY = { publicKeyB64: 'device-pub', secretKeyB64: 'device-sec' }
const SEAL_KEY = { publicKeyB64: 'seal-pub', secretKeyB64: 'seal-sec' }

const dirs: string[] = []
const cleanups: (() => void)[] = []
let savedTestSwitch: string | undefined

beforeEach(() => {
  savedTestSwitch = process.env.ORCA_TEST_TEAM_SHARING
  delete process.env.ORCA_TEST_TEAM_SHARING
  mockWindows.length = 0
})

afterEach(() => {
  vi.restoreAllMocks()
  cleanups.splice(0).forEach((cleanup) => cleanup())
  setSharedHosts(null)
  setSharedHostsOwner(null)
  if (savedTestSwitch !== undefined) {
    process.env.ORCA_TEST_TEAM_SHARING = savedTestSwitch
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'shared-bot-hosts-perf-'))
  dirs.push(dir)
  return dir
}

function openAccount(dir: string, userId: string | null, sharingOn = true): void {
  const cloud = userId
    ? { userId, cloudProfileId: `cp-${userId}`, email: `${userId}@example.test`, linkedAt: 1 }
    : undefined
  const profile = {
    ...createDefaultLocalOrcaProfile(1),
    kind: userId ? ('cloud-linked' as const) : ('local' as const),
    ...(cloud ? { cloud } : {})
  }
  const finish = initializeActiveTeamProfile(dir, profile)
  finish(
    cloud
      ? {
          identity: cloud,
          accessToken: 'access',
          refreshToken: 'refresh',
          expiresAt: 9e15,
          capabilities: {
            flags: { [ORCA_CLOUD_TEAM_SHARING_FLAG]: sharingOn },
            refreshedAt: 1,
            receivedAt: 1,
            refreshedAtSource: 'server'
          }
        }
      : undefined
  )
  observeActiveTeamSession(
    dir,
    profile.id,
    cloud
      ? {
          identity: cloud,
          capabilities: {
            flags: { [ORCA_CLOUD_TEAM_SHARING_FLAG]: sharingOn },
            refreshedAt: 1,
            receivedAt: 1,
            refreshedAtSource: 'server'
          }
        }
      : undefined
  )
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
      relay: {
        v: 1,
        directorUrl: 'https://director.example',
        cellUrl: 'https://cell.example',
        assignmentEpoch: 1,
        relayHostId: 'AbCdEf0123_-xyZ9',
        inviteToken: 'i'.repeat(43),
        e2eeFraming: 2,
        inviteExpiresAt: 1
      }
    }
  }
}

function seedSharesFile(dir: string, shares: unknown[]): void {
  writeFileSync(
    join(dir, SHARED_BOT_HOSTS_FILENAME),
    JSON.stringify({ v: 1, shares, declined: [] })
  )
}

function registerDesktop(
  dir: string,
  options: {
    isFenced?: () => boolean
    readShares?: () => Promise<unknown>
  } = {}
) {
  let signedInAccountCalls = 0
  const switchListeners: ((account: string | null) => void)[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: desktop shared hosts only read these ConnectorCloud members.
  const cloud = {
    signedInAccount: () => {
      signedInAccountCalls += 1
      return 'account-a'
    },
    isSigningOut: () => false,
    onAccountSwitched: (listener: (account: string | null) => void) => {
      switchListeners.push(listener)
    },
    origin: () => 'https://cloud.example',
    invites: { up: false, listen: () => () => true, releaseShares: () => {} },
    readShares: options.readShares ?? (async () => AWAY),
    call: async () => AWAY
  } as unknown as ConnectorCloud
  const hosts = registerSharedBotHostsHandlers({
    userDataPath: dir,
    cloud: () => cloud,
    isFenced: options.isFenced ?? (() => true),
    homes: { folderWorkspaceIds: () => [], deleteFolderWorkspace: async () => {} },
    phoneSharesChanged: () => {},
    ownAgents: () => ({ bots: [], hostKey: null }),
    onOwnKeyReady: () => {}
  })
  cleanups.push(() => hosts.stop())
  return {
    hosts,
    signedInAccountCalls: () => signedInAccountCalls,
    notifyAccountSwitched: (next: string | null) =>
      switchListeners.forEach((listener) => listener(next))
  }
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
      const { hosts } = registerDesktop(dir)
      await hosts.ready()

      let accountChecks = 0
      for (const entry of hosts.store.list()) {
        const value = entry.account
        Object.defineProperty(entry, 'account', {
          get: () => {
            accountChecks += 1
            return value
          },
          enumerable: true,
          configurable: true
        })
      }

      const send = vi.fn(async () => ({
        id: 'rpc-1',
        ok: true as const,
        result: { ok: true },
        _meta: { runtimeId: 'remote' }
      }))

      // Unrelated RPC miss: 0 account checks across answerHere, endedAnswer, and sidebar reorder.
      accountChecks = 0
      const missResult = await answerSharedHostFirst(
        'unrelated-paired-host',
        'agentSession.send',
        {},
        send
      )
      const missEnded = await sharedHostEndedAnswer('unrelated-paired-host', 'agentSession.send')
      const missOrder = setSharedBotHostSidebarOrder(hosts.store, 'unrelated-paired-host', 5)
      const rpcMissAccountChecks = accountChecks
      expect(rpcMissAccountChecks).toBe(0)
      expect(missResult).toEqual({
        id: 'rpc-1',
        ok: true,
        result: { ok: true },
        _meta: { runtimeId: 'remote' }
      })
      expect(missEnded).toBeNull()
      expect(missOrder).toBeNull()

      // Positive control: matching same-account share checks only that 1 entry, not all N.
      accountChecks = 0
      await answerSharedHostFirst('shared-bot-share-0', 'agentSession.send', {}, send)
      expect(accountChecks).toBe(1)

      // Switched-account control: foreign share is rejected with 1 check, unrelated miss stays 0.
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
      const { hosts, signedInAccountCalls } = registerDesktop(dir)
      await hosts.ready()

      profileSpy.mockClear()
      const envs = listSharedHostEnvironments()
      const keys = envs.map((env) => sharedHostKey(env.id))
      const listProfileResolutions = profileSpy.mock.calls.length + signedInAccountCalls()

      expect(envs).toHaveLength(count)
      expect(keys.every((key) => key !== null)).toBe(true)
      expect(listProfileResolutions).toBe(0)

      // Switched-account control: 0 listed, lookup returns null, still 0 profile resolutions.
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
      const shares: unknown[] = [
        ...Array.from({ length: foreignCount }, (_, i) => makeShareEntry(i, 'account-a')),
        makeShareEntry(foreignCount, 'account-b'),
        makeShareEntry(foreignCount + 1, undefined),
        // Unread foreign entry (unrecognized shape for this build) still gets removed without extra list scans.
        { shareId: 'share-unread-foreign', account: 'account-a', futureOnly: true }
      ]
      seedSharesFile(dir, shares)

      openAccount(dir, 'account-b', true)
      const { hosts } = registerDesktop(dir)
      await hosts.ready()
      expect(hosts.store.list()).toHaveLength(count)

      const closedEnvs: string[] = []
      vi.spyOn(requestConnections, 'closeRemoteRuntimeRequestConnection').mockImplementation(
        (envId) => {
          closedEnvs.push(envId)
        }
      )

      let locating = false
      let cleanupIdVisits = 0
      const origKeptForOthers = hosts.store.keptForOthers.bind(hosts.store)
      vi.spyOn(hosts.store, 'keptForOthers').mockImplementation((account) => {
        const result = origKeptForOthers(account)
        locating = true
        return result
      })
      const origRemove = hosts.store.remove.bind(hosts.store)
      vi.spyOn(hosts.store, 'remove').mockImplementation((ids) => {
        locating = false
        origRemove(ids)
      })
      for (const entry of hosts.store.list()) {
        const shareId = entry.shareId
        Object.defineProperty(entry, 'shareId', {
          get: () => {
            if (locating) {
              cleanupIdVisits += 1
            }
            return shareId
          },
          enumerable: true,
          configurable: true
        })
      }

      await hosts.leaveOtherAccounts('account-b')
      await hosts.flushed()

      expect(cleanupIdVisits).toBeLessThanOrEqual(count)
      expect(closedEnvs).toHaveLength(foreignCount)
      expect(new Set(closedEnvs).size).toBe(foreignCount)
      expect(closedEnvs).not.toContain(`shared-bot-share-${foreignCount}`)
      expect(closedEnvs).not.toContain(`shared-bot-share-${foreignCount + 1}`)

      // Same-account and unstamped older-build entries survive; foreign and unread entries are gone.
      expect(hosts.store.list().map((entry) => entry.shareId)).toEqual([
        `share-${foreignCount}`,
        `share-${foreignCount + 1}`
      ])
      const saved = readFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), 'utf8')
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
        (envId) =>
          openEnvs.has(envId)
            ? {
                state: 'ready',
                pendingRequestCount: 0,
                subscriptionCount: 0,
                reconnectAttempt: 0,
                lastConnectedAt: 1_000,
                lastClose: null,
                lastError: null
              }
            : null
      )
      let inTestConsumer = false
      const observedClosedEnvs: string[] = []
      cleanups.push(
        onRuntimeEnvironmentDiagnostics((event) => {
          inTestConsumer = true
          try {
            if (event.diagnostics.state === 'closed') {
              observedClosedEnvs.push(event.environmentId)
            }
          } finally {
            inTestConsumer = false
          }
        })
      )
      const makeTrackedEvent = (
        envId: string,
        state: 'ready' | 'closed',
        onLinkVisit: () => void,
        transportGeneration = 1
      ): Parameters<typeof publishRuntimeEnvironmentDiagnostics>[0] => {
        const event: Parameters<typeof publishRuntimeEnvironmentDiagnostics>[0] = {
          environmentId: envId,
          transportGeneration,
          diagnostics: {
            state,
            pendingRequestCount: 0,
            subscriptionCount: 0,
            reconnectAttempt: 0,
            lastConnectedAt: state === 'ready' ? 3_000 : 1_000,
            lastClose: state === 'closed' ? { code: 1000, reason: 'closed' } : null,
            lastError: null
          }
        }
        Object.defineProperty(event, 'environmentId', {
          get: () => {
            if (!inTestConsumer) {
              onLinkVisit()
            }
            return envId
          },
          enumerable: true,
          configurable: true
        })
        return event
      }

      const closedEnvs: string[] = []
      let closeDiagnosticsLinkVisits = 0
      vi.spyOn(requestConnections, 'closeRemoteRuntimeRequestConnection').mockImplementation(
        (envId) => {
          closedEnvs.push(envId)
          if (openEnvs.delete(envId)) {
            publishRuntimeEnvironmentDiagnostics(
              makeTrackedEvent(envId, 'closed', () => {
                closeDiagnosticsLinkVisits += 1
              })
            )
          }
        }
      )

      const published: SharedBotHostsState[] = []
      let inTeardown = false
      let teardownPublications = 0
      mockWindows.push({
        webContents: {
          isDestroyed: () => false,
          send: (channel, payload) => {
            if (channel === 'sharedBotHosts:changed') {
              published.push(payload)
              if (inTeardown) {
                teardownPublications += 1
              }
            }
          }
        }
      })

      let markInitialReadStarted: () => void = () => {}
      const initialReadStarted = new Promise<void>((resolve) => {
        markInitialReadStarted = resolve
      })
      let readSharesImpl: () => Promise<unknown> = async () => {
        markInitialReadStarted()
        return AWAY
      }

      openAccount(dir, 'account-a', true)
      const { hosts, notifyAccountSwitched } = registerDesktop(dir, {
        isFenced: () => false,
        readShares: () => readSharesImpl()
      })
      await initialReadStarted
      await hosts.refresh()

      const beforeSwitch = hosts.state()
      expect(beforeSwitch.hosts).toHaveLength(count)
      expect(beforeSwitch.hosts.every((host) => host.link === 'live')).toBe(true)

      let teardownAccountChecks = 0
      for (const entry of hosts.store.list()) {
        const value = entry.account
        Object.defineProperty(entry, 'account', {
          get: () => {
            if (inTeardown) {
              teardownAccountChecks += 1
            }
            return value
          },
          enumerable: true,
          configurable: true
        })
      }

      const origKeptForOthers = hosts.store.keptForOthers.bind(hosts.store)
      vi.spyOn(hosts.store, 'keptForOthers').mockImplementation((account) => {
        const result = origKeptForOthers(account)
        inTeardown = true
        return result
      })
      const origRemove = hosts.store.remove.bind(hosts.store)
      vi.spyOn(hosts.store, 'remove').mockImplementation((ids) => {
        inTeardown = false
        origRemove(ids)
      })
      let refreshRequests = 0
      let teardownRefreshes = 0
      const origRefresh = hosts.refresh.bind(hosts)
      vi.spyOn(hosts, 'refresh').mockImplementation(() => {
        refreshRequests += 1
        if (inTeardown) {
          teardownRefreshes += 1
        }
        return origRefresh()
      })

      let markPostSwitchReadStarted: () => void = () => {}
      const postSwitchReadStarted = new Promise<void>((resolve) => {
        markPostSwitchReadStarted = resolve
      })
      let resolvePostSwitchRead: (value: unknown) => void = () => {}
      const postSwitchRead = new Promise<unknown>((resolve) => {
        resolvePostSwitchRead = resolve
      })
      readSharesImpl = () => {
        markPostSwitchReadStarted()
        return postSwitchRead
      }

      published.length = 0
      closedEnvs.length = 0
      observedClosedEnvs.length = 0
      closeDiagnosticsLinkVisits = 0

      // Live A -> B switch while Orca Cloud stays 503.
      openAccount(dir, 'account-b', true)
      notifyAccountSwitched('account-b')
      await postSwitchReadStarted

      expect(teardownPublications).toBe(0)
      expect(teardownRefreshes).toBe(0)
      expect(teardownAccountChecks).toBe(0)
      expect(closeDiagnosticsLinkVisits).toBe(0)
      expect(observedClosedEnvs).toEqual(closedEnvs)
      expect(published).toEqual([{ hosts: [], sharing: true, requests: [] }])
      expect(refreshRequests).toBe(1)
      expect(closedEnvs).toHaveLength(count)
      expect(new Set(closedEnvs).size).toBe(count)
      expect(hosts.store.list()).toEqual([])
      expect(listSharedHostEnvironments()).toEqual([])
      expect(sharedHostKey('shared-bot-share-0')).toBeNull()
      expect(hosts.phones.phoneShares()).toEqual({ shares: [], requests: [] })

      // Closed links unsubscribed diagnostics: late events for old links must not publish.
      publishRuntimeEnvironmentDiagnostics({
        environmentId: 'shared-bot-share-0',
        transportGeneration: 2,
        diagnostics: {
          state: 'ready',
          pendingRequestCount: 0,
          subscriptionCount: 0,
          reconnectAttempt: 0,
          lastConnectedAt: 2_000,
          lastClose: null,
          lastError: null
        }
      })
      expect(published).toHaveLength(1)

      // Post-switch 503 completes; old keys stay removed on disk.
      resolvePostSwitchRead(AWAY)
      await hosts.settled()
      await hosts.flushed()
      const saved = readFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), 'utf8')
      expect(saved).not.toContain('share-0')
      expect(saved).not.toContain('secretKeyB64')
      expect(hosts.state()).toEqual({ hosts: [], sharing: true, requests: [] })

      // Clean recovery when Orca Cloud answers for account B, and ordinary link updates still fire.
      readSharesImpl = async () => ({
        ok: true,
        value: {
          shares: [
            {
              shareId: 'share-b1',
              botId: 'bot-b1',
              botName: 'Nova',
              ownerName: 'Bea',
              hostOnline: false,
              state: 'ready',
              held: []
            }
          ]
        }
      })
      await hosts.refresh()
      await hosts.flushed()

      expect(hosts.state().hosts).toMatchObject([{ shareId: 'share-b1', botName: 'Nova' }])
      expect(hosts.store.list().map((e) => ({ shareId: e.shareId, account: e.account }))).toEqual([
        { shareId: 'share-b1', account: 'account-b' }
      ])
      let positiveControlLinkVisits = 0
      publishRuntimeEnvironmentDiagnostics(
        makeTrackedEvent(
          'shared-bot-share-b1',
          'ready',
          () => {
            positiveControlLinkVisits += 1
          },
          1
        )
      )
      expect(positiveControlLinkVisits).toBe(1)
      expect(published.at(-1)?.hosts).toMatchObject([{ shareId: 'share-b1', link: 'live' }])
    }
  )
})
