import { mkdtempSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'
import type { SharedBotHostsState } from '#shared/bots/shared-with-me/shared-bot-hosts'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '#shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import { ORCA_CLOUD_TEAM_SHARING_FLAG } from '#shared/orca-profiles/orca-cloud-capabilities'
import { createDefaultLocalOrcaProfile } from '#shared/orca-profiles/orca-profiles'
import { setSharedHosts } from '#shared/remote-runtime/pairing/shared-host-keys'
import { setAllWindowBroadcaster } from '../host/full-window-broadcast-port'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { SHARED_BOT_HOSTS_FILENAME } from '../bots/shared-with-me/shared-bot-host-store'
import { setSharedHostsOwner } from '../bots/shared-with-me/runtime-environment-shared-hosts'
import type { IpcHandleListener } from './lazy-ipc-group'
import { registerSharedBotHostsHandlers } from './shared-bot-hosts'

export const AWAY = { ok: false, status: 503, error: 'unavailable', retryAfterMs: null } as const
export const HOST_KEY = Buffer.from(
  NODE_PAIRED_E2EE_PRIMITIVES.generateKeyPair().publicKey
).toString('base64')
export const RELAY = {
  v: 1 as const,
  directorUrl: 'https://director.example',
  cellUrl: 'https://cell.example',
  assignmentEpoch: 1,
  relayHostId: 'AbCdEf0123_-xyZ9',
  inviteToken: 'i'.repeat(43),
  e2eeFraming: 2 as const,
  inviteExpiresAt: 1
}

export const diag = (state: 'ready' | 'closed', lastConnectedAt = 1_000) => ({
  state,
  pendingRequestCount: 0,
  subscriptionCount: 0,
  reconnectAttempt: 0,
  lastConnectedAt,
  lastClose: state === 'closed' ? { code: 1000, reason: 'closed' } : null,
  lastError: null
})

export const savedFile = (dir: string): string =>
  readFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), 'utf8')

export function watchPublished(onPublish?: () => void): SharedBotHostsState[] {
  const published: SharedBotHostsState[] = []
  setAllWindowBroadcaster((ch, payload) => {
    if (ch === 'sharedBotHosts:changed') {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: channel payload is SharedBotHostsState.
      published.push(payload as SharedBotHostsState)
      onPublish?.()
    }
  })
  return published
}

export function openAccount(dir: string, userId: string | null, sharingOn = true): void {
  const cloud = userId
    ? { userId, cloudProfileId: `cp-${userId}`, email: `${userId}@example.test`, linkedAt: 1 }
    : undefined
  const profile = {
    ...createDefaultLocalOrcaProfile(1),
    kind: userId ? ('cloud-linked' as const) : ('local' as const),
    ...(cloud ? { cloud } : {})
  }
  const capabilities = {
    flags: { [ORCA_CLOUD_TEAM_SHARING_FLAG]: sharingOn },
    refreshedAt: 1,
    receivedAt: 1,
    refreshedAtSource: 'server' as const
  }
  const session = cloud ? { identity: cloud, capabilities } : undefined
  initializeActiveTeamProfile(
    dir,
    profile
  )(session ? { ...session, accessToken: 'a', refreshToken: 'r', expiresAt: 9e15 } : undefined)
  observeActiveTeamSession(dir, profile.id, session)
}

export function createDesktopSharedHostsFixture(prefix: string) {
  const dirs: string[] = []
  const cleanups: (() => void)[] = []
  let savedTestSwitch: string | undefined

  beforeEach(() => {
    // Another file in this worker may have left its window broadcast behind.
    setAllWindowBroadcaster(null)
    savedTestSwitch = process.env.ORCA_TEST_TEAM_SHARING
    delete process.env.ORCA_TEST_TEAM_SHARING
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    cleanups.splice(0).forEach((cleanup) => cleanup())
    setAllWindowBroadcaster(null)
    setSharedHosts(null)
    setSharedHostsOwner(null)
    if (savedTestSwitch !== undefined) {
      process.env.ORCA_TEST_TEAM_SHARING = savedTestSwitch
    }
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  const tempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }

  const registerDesktop = (
    dir: string,
    options: {
      isFenced?: () => boolean
      signedInAccount?: () => string | null
      holdOk?: boolean
      readShares?: () => Promise<unknown>
      call?: () => Promise<unknown>
      homeIds?: () => string[]
      deleteHome?: (id: string) => Promise<unknown>
    } = {}
  ) => {
    const handlers = new Map<string, IpcHandleListener>()
    const switchListeners: ((account: string | null) => void)[] = []
    let holdCalls = 0
    let signedInAccountCalls = 0
    const cloud = {
      signedInAccount: () => {
        signedInAccountCalls += 1
        return options.signedInAccount ? options.signedInAccount() : 'account-a'
      },
      isSigningOut: () => false,
      onAccountSwitched: (listener: (account: string | null) => void) =>
        switchListeners.push(listener),
      origin: () => 'https://cloud.example',
      invites: { up: false, listen: () => () => true, releaseShares: () => {} },
      readShares: options.readShares ?? (async () => AWAY),
      call: async () => {
        holdCalls += 1
        if (options.call) {
          return options.call()
        }
        return options.holdOk ? { ok: true, value: { status: 'held' } } : AWAY
      }
    }
    let stopped = false
    type Options = Parameters<typeof registerSharedBotHostsHandlers>[0]
    const hosts = registerSharedBotHostsHandlers({
      userDataPath: dir,
      registrar: {
        handle: (ch, fn) => handlers.set(ch, fn),
        removeHandler: (ch) => handlers.delete(ch)
      },
      onFocus: () => {},
      isFenced: () => stopped || (options.isFenced?.() ?? false),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: desktop handlers only read these runtime members.
      runtime: {
        parts: {
          host: {},
          bots: {
            getConnectorCloud: () => cloud,
            notifySharedBotsChanged: () => {},
            onBotShareHostKeyReady: () => () => {}
          }
        },
        deleteFolderWorkspace: (id: string) => options.deleteHome?.(id) ?? Promise.resolve()
      } as unknown as Options['runtime'],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: desktop handlers only read bots and folder workspaces.
      store: {
        getBots: () => [],
        getFolderWorkspaces: () => (options.homeIds?.() ?? []).map((id) => ({ id }))
      } as unknown as Options['store']
    })
    cleanups.push(() => {
      stopped = true
      hosts.stop()
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: desktop handlers ignore the IPC event argument.
    const ipcEvent = null as unknown as Parameters<IpcHandleListener>[0]
    return {
      hosts,
      invoke: (ch: string, arg?: unknown) => Promise.resolve(handlers.get(ch)!(ipcEvent, arg)),
      holdCalls: () => holdCalls,
      signedInAccountCalls: () => signedInAccountCalls,
      notifyAccountSwitched: (next: string | null) => switchListeners.forEach((fn) => fn(next))
    }
  }

  return { tempDir, cleanups, registerDesktop }
}
