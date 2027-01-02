// A call to a shared agent whose owner stopped sharing it is answered here as no longer shared, never
// sent to the host as a paired server's call (which would read as an unknown server).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SHARED_BOT_HOST_ERRORS,
  SHARED_BOT_UNSHARED_MESSAGE
} from '#shared/bots/shared-with-me/shared-bot-hosts'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RemoteRuntimeSharedConnectionDiagnostics } from '#shared/remote-runtime/control/remote-runtime-shared-control-types'
import { publishRuntimeEnvironmentDiagnostics } from '../../runtime/environments/status/runtime-environment-diagnostics-broadcast'
import type * as HostLink from './shared-bot-host-link'
import type { SharedBotHostEntry } from './shared-bot-host-store'
import { SharedBotHosts } from './shared-bot-hosts'
import type { MineShare } from './shared-bot-pairing'
import type { SharedBotsCloud } from './shared-bots-cloud'

const HOUR = 60 * 60 * 1000
const SLOW_DIAL_MS = 10_000
vi.mock('./shared-bot-host-link', async (original) => {
  const real = await original<typeof HostLink>()
  return {
    ...real,
    sharedBotHostLink: (deps: Parameters<typeof real.sharedBotHostLink>[0]) => ({
      ...real.sharedBotHostLink(deps),
      connect: () => new Promise((resolve) => setTimeout(resolve, SLOW_DIAL_MS, 'offline'))
    })
  }
})
const OFFER: NonNullable<SharedBotHostEntry['offer']> = {
  v: 1,
  relay: {
    v: 1,
    directorUrl: 'https://director.example',
    cellUrl: 'https://cell.example',
    assignmentEpoch: 1,
    relayHostId: 'AbCdEf0123_-xyZ9',
    inviteToken: 'i'.repeat(43),
    e2eeFraming: 2,
    inviteExpiresAt: 1_000_000
  },
  hostPublicKeyB64: 'h',
  deviceId: 'device-1',
  botId: 'bot-a'
}

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const share = (shareId: string): MineShare => ({
  shareId,
  botId: `bot-${shareId}`,
  botName: 'Ivy',
  ownerName: 'Jinwoo Hong',
  hostOnline: true,
  state: 'ready',
  held: []
})

/** The account's shared hosts over a cloud whose list and accepts answer as each test says. */
function hosts(cloud: {
  mine: () => MineShare[] | Promise<MineShare[]>
  accept: (shareId: string) => Promise<void>
  now?: () => number
  account?: () => string
}) {
  const dir = mkdtempSync(join(tmpdir(), 'shared-bot-revoke-'))
  dirs.push(dir)
  const sharesCloud: SharedBotsCloud = {
    mine: async () => ({ ok: true, value: { v: 1, shares: await cloud.mine() } }),
    accept: async (shareId) => {
      await cloud.accept(shareId)
      return { ok: true, value: { status: 'queued' } }
    },
    decline: async () => ({ ok: true, value: { status: 'declined' } }),
    hold: async () => ({ ok: true, value: { status: 'held' } })
  }
  return new SharedBotHosts({
    userDataPath: dir,
    account: cloud.account ?? (() => 'ada'),
    onlyAccount: cloud.account !== undefined,
    cloud: () => sharesCloud,
    publish: () => {},
    now: cloud.now ?? (() => 1_000)
  })
}

const errorOf = (response: RuntimeRpcResponse<unknown>) => (response.ok ? null : response.error)
const unshared = { code: SHARED_BOT_HOST_ERRORS.unshared, message: SHARED_BOT_UNSHARED_MESSAGE }

const sendNever = () => Promise.reject(new Error('sent to the host'))

describe('a call to a shared agent whose owner stopped sharing it', () => {
  it('answers no longer shared once the share list drops it, and sends a kept share’s calls on', async () => {
    let mine = [share('a')]
    const service = hosts({ mine: () => mine, accept: async () => {} })
    await service.refresh()
    const { environmentId } = service.views()[0]!
    // Kept: the paired path sends it.
    expect(await service.answerHere(environmentId, 'bots.list', {}, sendNever)).toBeNull()
    mine = []
    await service.refresh()
    const after = await service.answerHere(environmentId, 'bots.list', {}, sendNever)
    service.stop()
    expect(after && errorOf(after)).toEqual(unshared)
    // Never one of these shares: the paired path answers it as any other server.
    expect(await service.answerHere('env-unknown', 'bots.list', {}, sendNever)).toBeNull()
  })

  it('goes once its host’s slow redial ends, when the cloud knew only after the drop', async () => {
    vi.useFakeTimers()
    try {
      let mine = [share('a')]
      const service = hosts({ mine: () => mine, accept: async () => {} })
      await service.refresh()
      const { environmentId } = service.views()[0]!
      service.store.put({ ...service.store.get('a')!, offer: OFFER })
      const hostIs = (state: RemoteRuntimeSharedConnectionDiagnostics['state']) =>
        publishRuntimeEnvironmentDiagnostics({
          environmentId,
          transportGeneration: 1,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the link reads only `state`.
          diagnostics: { state } as RemoteRuntimeSharedConnectionDiagnostics
        })
      hostIs('ready')
      hostIs('closed')
      // The read the drop started still finds the share, and dials its host again.
      await vi.advanceTimersByTimeAsync(1_000)
      expect(service.views()).toHaveLength(1)
      mine = []
      await vi.advanceTimersByTimeAsync(SLOW_DIAL_MS)
      expect(service.views()).toEqual([])
      // Closing its links on a stop plans no read.
      mine = [share('b')]
      await service.refresh()
      service.stop()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  // Who is on a team is told only to its own people, and never as the reason once the share ended.
  it.each([
    { what: 'the hour is over', id: 'team-k-a', after: HOUR, back: false, stays: true },
    {
      what: 'its owner ended it before',
      id: 'team-k-a',
      after: HOUR / 2,
      back: false,
      stays: false
    },
    {
      what: 'its owner was back on the team',
      id: 'team-k-a',
      after: HOUR,
      back: true,
      stays: false
    },
    { what: 'they had it by mail', id: 'a', after: HOUR, back: false, stays: false }
  ])(
    'keeps an ended agent’s row, without a reason, only after its owner was missing: $what',
    async (one) => {
      let now = 1_000
      let account = 'ada'
      let mine = [share(one.id)]
      const service = hosts({
        mine: () => mine,
        accept: async () => {},
        now: () => now,
        account: () => account
      })
      await service.refresh()
      const { environmentId } = service.views()[0]!
      const ownerLeft = { owner: 'Maya', team: 'Acme', bot: 'Ivy' }
      service.noteAnswer(environmentId, 'bots.list', {
        id: '1',
        ok: false,
        error: {
          code: 'forbidden',
          message: '',
          data: { reason: 'bot_team_paused', ownerLeft: { ...ownerLeft, endsInMs: HOUR } }
        },
        _meta: { runtimeId: 'host' }
      })
      const answered = { id: '2', ok: true as const, result: {}, _meta: { runtimeId: 'host' } }
      // Answered during the pause too: it proves nothing.
      service.noteAnswer(environmentId, 'status.get', answered)
      expect(service.views()[0]!.ownerLeaving).toEqual(one.id === 'a' ? undefined : ownerLeft)
      if (one.back) {
        service.noteAnswer(environmentId, 'bots.list', answered)
      }
      now += one.after
      mine = []
      await service.refresh()
      const after = await service.answerHere(environmentId, 'bots.list', {}, sendNever)
      expect(after && errorOf(after)).toEqual(unshared)
      const ended = service.views()
      expect(ended.map((view) => view.ended)).toEqual(one.stays ? [true] : [])
      expect(JSON.stringify(ended)).not.toContain('Acme')
      // Saved like any row's place, else a drag past it fails and the others keep a wrong order.
      expect(service.setSidebarOrder(environmentId, 2)).toBe(one.stays ? 'changed' : null)
      expect(service.views().map((view) => view.sidebarOrder)).toEqual(one.stays ? [2] : [])
      account = 'grace'
      expect(service.views()).toEqual([])
      account = 'ada'
      // Shared again by mail and ended once more: the old row isn't shown for it.
      mine = [{ ...share('b'), botId: share(one.id).botId }]
      await service.refresh()
      mine = []
      await service.refresh()
      expect(service.views()).toEqual([])
      service.stop()
    }
  )
})
