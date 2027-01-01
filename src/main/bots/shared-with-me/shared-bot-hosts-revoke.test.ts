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
    account: () => 'ada',
    cloud: () => sharesCloud,
    publish: () => {},
    now: () => 1_000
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

  // Who is on a team is told only to its own people, and only while the share stands.
  it.each([
    { what: 'on the team', id: 'team-k-a', told: true },
    { what: 'by mail', id: 'a', told: false }
  ])('says the owner left the team until it ends, never as why it ended: $what', async (one) => {
    let mine = [share(one.id)]
    const service = hosts({ mine: () => mine, accept: async () => {} })
    await service.refresh()
    const { environmentId } = service.views()[0]!
    const ownerLeft = { owner: 'Maya', team: 'Acme', bot: 'Ivy' }
    const hear = (
      answer: { ok: true; result: object } | { ok: false; error: object },
      method: string
    ) =>
      service.noteAnswer(environmentId, method, {
        id: '1',
        _meta: { runtimeId: 'host' },
        ...answer
      } as RuntimeRpcResponse<unknown>)
    const refused = {
      ok: false as const,
      error: { code: 'forbidden', message: '', data: { reason: 'bot_team_paused', ownerLeft } }
    }
    const answered = { ok: true as const, result: {} }
    const shown = () => service.views().map((view) => view.ownerLeaving)
    hear(refused, 'bots.list')
    // Answered during the pause too: it proves nothing.
    hear(answered, 'status.get')
    expect(shown()).toEqual([one.told ? ownerLeft : undefined])
    hear(answered, 'bots.list')
    expect(shown()).toEqual([undefined])

    hear(refused, 'bots.list')
    mine = []
    await service.refresh()
    const after = await service.answerHere(environmentId, 'bots.list', {}, sendNever)
    expect(after && errorOf(after)).toEqual(unshared)
    expect(service.views()).toEqual([])
    // Shared again under the same id: the old word isn't told for it.
    mine = [share(one.id)]
    await service.refresh()
    expect(shown()).toEqual([undefined])
    service.stop()
  })
})
