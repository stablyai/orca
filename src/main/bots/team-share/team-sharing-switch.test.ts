// Sharing follows the signed-in account's `bots.teamSharing` flag, read through the real session
// capabilities: off (no flag, signed out, before sign-in loads) nothing of it reads, lists, holds the
// connector or takes a share delivery, and what is stored stays as it was; it turns on and off live.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultLocalOrcaProfile } from '../../../shared/orca-profiles/orca-profiles'
import { ORCA_CLOUD_TEAM_SHARING_FLAG } from '../../../shared/orca-profiles/orca-cloud-capabilities'
import type { SharedBotHostsState } from '../../../shared/bots/shared-bot-hosts'
import type { BotShare } from '../../../shared/bots/bot-team-shares'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import { hostNeedsConnector } from '../../connector-cloud/connector-connection-need'
import { connectorBots } from '../../connector-cloud/connector-places'
import { dispatchDelivery } from '../../connector-cloud/connector-deliveries'
import { fakeMachine, fakeSeam } from '../../connector-cloud/fake-connector-seam.test-fixture'
import {
  newSharedBotHostEntry,
  SHARED_BOT_HOSTS_FILENAME,
  SharedBotHostStore
} from '../shared-with-me/shared-bot-host-store'
import { makeTestBot } from '../bot.test-fixture'
import { teamSharingOn } from './team-sharing-switch'
import { keptSharedHostRegistry } from '../shared-with-me/shared-bot-host-key'
import { ConnectorBotPurposes } from '../../connector-cloud/connector-bot-purposes'
import { ConnectorBotGoogle } from '../../connector-cloud/connector-bot-google'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel)
  },
  BrowserWindow: { getAllWindows: () => [] }
}))

const identity = {
  userId: 'user_a',
  cloudProfileId: 'cloud_a',
  email: 'a@example.test',
  linkedAt: 1
}
const profile = { ...createDefaultLocalOrcaProfile(1), cloud: identity }

/** The signed-in session as Orca Cloud last gave it, with the sharing flag `on`. */
function session(on: boolean) {
  return {
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: 2,
    identity,
    capabilities: { flags: { [ORCA_CLOUD_TEAM_SHARING_FLAG]: on }, refreshedAt: 1 }
  }
}

/** Sets the flag as a refreshed session does, and lets its listeners hear it. */
async function flag(on: boolean | null): Promise<void> {
  observeActiveTeamSession('/orca', profile.id, on === null ? undefined : session(on))
  await Promise.resolve()
}

const share: BotShare = {
  kind: 'account',
  shareId: 'share-alice',
  accountId: 'acct-alice',
  name: 'Alice',
  email: 'alice@example.com',
  addedAt: 1,
  acceptedAt: 2
}

let testSwitch: string | undefined
const dirs: string[] = []
beforeEach(() => {
  testSwitch = process.env.ORCA_TEST_TEAM_SHARING
  delete process.env.ORCA_TEST_TEAM_SHARING
  initializeActiveTeamProfile('/orca', profile)
})
afterEach(async () => {
  await flag(null)
  if (testSwitch !== undefined) {
    process.env.ORCA_TEST_TEAM_SHARING = testSwitch
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('is off before sign-in loads, signed in without the flag, and signed out', async () => {
  expect(teamSharingOn()).toBe(false)
  await flag(false)
  expect(teamSharingOn()).toBe(false)
  await flag(true)
  expect(teamSharingOn()).toBe(true)
  await flag(null)
  expect(teamSharingOn()).toBe(false)
})

it('is never on by the test switch in a packaged build', () => {
  // The environment slot as it was, put back after: a test process may have none installed.
  const slot = Symbol.for('orca.host.appEnvironment')
  const before = Object.getOwnPropertyDescriptor(globalThis, slot)
  process.env.ORCA_TEST_TEAM_SHARING = '1'
  try {
    expect(teamSharingOn()).toBe(true)
    setAppEnvironment({
      getPath: () => tmpdir(),
      getAppPath: () => tmpdir(),
      getVersion: () => '0.0.0',
      isPackaged: () => true,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    expect(teamSharingOn()).toBe(false)
  } finally {
    Object.defineProperty(
      globalThis,
      slot,
      before ?? { value: undefined, writable: true, configurable: true }
    )
    delete process.env.ORCA_TEST_TEAM_SHARING
  }
})

it('keeps every removed host’s cleanup while off: no kept share is none, and a kept one stays kept', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'team-sharing-kept-'))
  dirs.push(dir)
  const store = new SharedBotHostStore(dir)
  await store.load()
  const registry = keptSharedHostRegistry(
    store,
    () => [],
    () => store.load(),
    teamSharingOn
  )
  // A regular user's: nothing kept, so every other removed paired server is cleaned up.
  expect(registry.keptEnvironmentIds()).toEqual([])
  const entry = newSharedBotHostEntry({
    shareId: 'share-1',
    botId: 'bot-1',
    botName: 'Ivy',
    ownerName: 'Jo Kim'
  })
  store.put(entry)
  // Off, a kept share's saved state survives, and nothing of it is reached.
  expect(registry.keptEnvironmentIds()).toEqual([entry.environmentId])
  expect(registry.environmentIds()).toEqual([])
  expect(registry.host(entry.environmentId)).toBeNull()
  await store.flushed()
})

describe('the agents shared with this account', () => {
  it('off at launch reads and lists nothing and leaves the kept shares as they are; on and off apply live', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'team-sharing-switch-'))
    dirs.push(dir)
    const kept = new SharedBotHostStore(dir)
    const entry = newSharedBotHostEntry({
      shareId: 'share-1',
      botId: 'bot-1',
      botName: 'Ivy',
      ownerName: 'Jo Kim'
    })
    kept.put(entry)
    await kept.flushed()
    const file = join(dir, SHARED_BOT_HOSTS_FILENAME)
    const bytes = readFileSync(file, 'utf8')
    let reads = 0
    let fenced = false
    const invitesStop = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: shared-agent hosts use only these cloud fields.
    const cloud = {
      readShares: async () => {
        reads += 1
        if (fenced) {
          return { ok: false, status: 401, error: 'signed_out', retryAfterMs: null }
        }
        return { ok: false, status: null, error: null, retryAfterMs: null }
      },
      call: async () => ({ ok: false, status: null, error: null, retryAfterMs: null }),
      signedInAccount: () => (fenced ? null : 'acct-ada'),
      origin: () => null,
      invites: { up: false, listen: () => {}, releaseShares: invitesStop }
    } as unknown as ConnectorCloud
    const { registerSharedBotHostsHandlers } = await import('../../ipc/shared-bot-hosts')
    const hosts = registerSharedBotHostsHandlers({
      userDataPath: dir,
      cloud: () => cloud,
      isFenced: () => fenced,
      homes: { folderWorkspaceIds: () => [], deleteFolderWorkspace: async () => {} },
      phoneSharesChanged: () => {},
      ownAgents: { host: () => ({ bots: [], hostKey: null }), onKeyReady: () => () => {} }
    })
    const list = async (): Promise<SharedBotHostsState> =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list handler answers SharedBotHostsState.
      (await handlers.get('sharedBotHosts:list')!({})) as SharedBotHostsState
    try {
      expect(await list()).toEqual({ hosts: [], sharing: false, requests: [] })
      await hosts.refresh()
      expect(await handlers.get('sharedBotHosts:accept')!({}, { shareId: 'share-1' })).toBe(false)
      expect(reads).toBe(0)
      expect(readFileSync(file, 'utf8')).toBe(bytes)

      await flag(true)
      await vi.waitFor(() => expect(reads).toBeGreaterThan(0))
      const on = await list()
      expect(on.sharing).toBe(true)
      expect(on.hosts.map((host) => host.environmentId)).toEqual([entry.environmentId])

      await flag(false)
      expect(await list()).toEqual({ hosts: [], sharing: false, requests: [] })
      expect(invitesStop).toHaveBeenCalled()
      const readsWhenOff = reads
      await hosts.refresh()
      expect(reads).toBe(readsWhenOff)
      expect(readFileSync(file, 'utf8')).toContain(entry.environmentId)

      fenced = true
      hosts.stop()
      await flag(true)
      await hosts.refresh()
      await hosts.flushed()
      expect(reads).toBe(readsWhenOff)
      expect(readFileSync(file, 'utf8')).toBe(bytes)
    } finally {
      hosts.stop()
      await hosts.flushed()
    }
  })
})

it('offers sharing in a rig forced on with no Orca Cloud to answer, signed out', async () => {
  process.env.ORCA_TEST_TEAM_SHARING = '1'
  const dir = mkdtempSync(join(tmpdir(), 'team-sharing-rig-'))
  dirs.push(dir)
  const { registerSharedBotHostsHandlers } = await import('../../ipc/shared-bot-hosts')
  const hosts = registerSharedBotHostsHandlers({
    userDataPath: dir,
    cloud: () => null,
    isFenced: () => false,
    homes: { folderWorkspaceIds: () => [], deleteFolderWorkspace: async () => {} },
    phoneSharesChanged: () => {},
    ownAgents: { host: () => ({ bots: [], hostKey: null }), onKeyReady: () => () => {} }
  })
  try {
    await hosts.refresh()
    expect(await handlers.get('sharedBotHosts:list')!({})).toMatchObject({ sharing: true })
  } finally {
    delete process.env.ORCA_TEST_TEAM_SHARING
    hosts.stop()
    await hosts.flushed()
  }
})

describe('the agents this computer shares', () => {
  const sharedOnly = makeTestBot({ id: 'bot-1', shares: [share] })

  it('holds no connector for a share alone, tells the cloud of no share and no card, off', async () => {
    expect(hostNeedsConnector([sharedOnly], [])).toBe(false)
    const off = connectorBots({ getBots: () => [sharedOnly] })
    expect(off[0]).not.toHaveProperty('sharedWith')
    expect(off[0]).not.toHaveProperty('agentCard')

    await flag(true)
    expect(hostNeedsConnector([sharedOnly], [])).toBe(true)
    expect(connectorBots({ getBots: () => [sharedOnly] })[0]?.sharedWith).toEqual([
      { shareId: 'share-alice', accountId: 'acct-alice' }
    ])
  })

  it('reads no purpose of a shared agent and sends none while off', async () => {
    const readSoul = vi.fn(async () => 'Reviews pull requests for the web team.')
    const purposes = new ConnectorBotPurposes({ bots: () => [sharedOnly], readSoul })
    await purposes.refresh()
    expect(readSoul).not.toHaveBeenCalled()
    expect(
      connectorBots({ getBots: () => [sharedOnly] }, true, [], null, () => 'A purpose')[0]
    ).not.toHaveProperty('botPurpose')

    await flag(true)
    await purposes.refresh()
    expect(readSoul).toHaveBeenCalled()
    expect(purposes.of(sharedOnly.id)).toBeDefined()
  })

  it('reads no Google account for a shared agent’s card while off', async () => {
    const accounts = vi.fn(async () => [])
    const google = new ConnectorBotGoogle({
      bots: () => [{ ...sharedOnly, google: true }],
      accounts
    })
    await google.refresh()
    expect(accounts).not.toHaveBeenCalled()
    await flag(true)
    await google.refresh()
    expect(accounts).toHaveBeenCalled()
  })

  it('takes no share delivery while off, so nothing of it is written', async () => {
    const resolved = vi.fn(async () => true)
    const delivery = {
      kind: 'share_resolved',
      deliveryId: 'd1',
      expiresAt: 1_800_000_060_000,
      conversation: { source: 'orca', externalId: 'share-carol' },
      shareId: 'share-carol',
      botId: 'bot-1',
      email: 'carol@example.com',
      accountId: 'acct-carol'
    }
    const dispatch = () =>
      dispatchDelivery(
        fakeSeam().seam,
        fakeMachine(() => null).conversationHost(),
        { runTrigger: async () => false, shareResolved: resolved },
        delivery,
        () => 60_000
      )?.done
    expect(await dispatch()).toEqual({ outcome: 'unsupported' })
    expect(resolved).not.toHaveBeenCalled()

    await flag(true)
    expect(await dispatch()).toEqual({ outcome: 'accepted' })
    expect(resolved).toHaveBeenCalledOnce()
  })
})
