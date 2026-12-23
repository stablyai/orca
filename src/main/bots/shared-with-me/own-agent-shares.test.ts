// The computer that runs an agent shared with its owner's own account neither offers nor keeps it, and
// hides nothing it isn't sure of.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { newSharedBotHostEntry, SharedBotHostStore } from './shared-bot-host-store'
import type { MineShare } from './shared-bot-pairing'
import { SwitchedSharedBotHosts } from './switched-shared-bot-hosts'

const dirs: string[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const share: MineShare = {
  shareId: 'share-1',
  botId: 'bot-1',
  botName: 'Ivy',
  ownerName: 'Ada',
  hostOnline: true,
  state: 'needs-accept',
  held: [],
  hostKey: 'key-a'
}

function computer(shares: MineShare[], key: string | null) {
  const dir = mkdtempSync(join(tmpdir(), 'own-agent-shares-'))
  dirs.push(dir)
  const declines: string[] = []
  const listeners = new Set<() => void>()
  const own = {
    bots: [
      {
        id: 'bot-1',
        shares: [
          { kind: 'invite' as const, shareId: 'share-1', email: 'ada@example.com', addedAt: 0 }
        ]
      }
    ],
    hostKey: key
  }
  const service = new SwitchedSharedBotHosts(
    {
      userDataPath: dir,
      account: () => 'ada',
      cloud: () => ({
        mine: async () => ({ ok: true, value: { v: 1, shares } }),
        accept: async () => ({ ok: true, value: { status: 'queued' } }),
        decline: async (shareId) => {
          declines.push(shareId)
          return { ok: true, value: { status: 'declined' } }
        },
        hold: async () => ({ ok: true, value: { status: 'held' } })
      }),
      publish: () => {}
    },
    () => true,
    {
      host: () => own,
      onKeyReady: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    }
  )
  const keyReady = (hostKey: string) => {
    own.hostKey = hostKey
    listeners.forEach((listener) => listener())
  }
  return { service, dir, declines, keyReady }
}

const offered = (service: SwitchedSharedBotHosts) =>
  service.state().requests?.map((request) => request.shareId)

describe('an agent its owner shared with their own account', () => {
  it.each([
    ['runs here', {}, []],
    ['is a share this computer never made', { shareId: 'share-2' }, ['share-2']],
    ['is another agent', { botId: 'bot-2' }, ['share-1']],
    ['runs on another computer', { hostKey: 'key-b' }, ['share-1']],
    ['names no key', { hostKey: undefined }, ['share-1']]
  ])('waiting for Accept, when it %s', async (_when, listed, expected) => {
    const { service } = computer([{ ...share, ...listed }], 'key-a')
    await service.refresh()
    service.stop()
    expect(offered(service)).toEqual(expected)
  })

  it('is offered while this computer has no key, and no more once the key came late', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { service, keyReady } = computer([share], null)
    void service.refresh()
    await vi.waitFor(() => expect(offered(service)).toEqual(['share-1']), {
      interval: 1_000,
      timeout: 20_000
    })
    keyReady('key-a')
    await vi.waitFor(() => expect(offered(service)).toEqual([]))
    service.stop()
  })

  it('is gone from the kept list before launch first shows it, undeclined, with no cloud answer', async () => {
    const { service, dir, declines, keyReady } = computer([], null)
    const before = new SharedBotHostStore(dir)
    const kept = (shareId: string, hostKey?: string) => ({
      ...newSharedBotHostEntry({ ...share, shareId }),
      hostKey
    })
    before.update({
      put: [kept('share-1', 'key-a'), kept('from-b', 'key-b'), kept('no-key')]
    })
    await before.flushed()
    const listed = service.ready().then(() => service.views().map((view) => view.shareId))
    await new Promise((resolve) => setTimeout(resolve, 50))
    keyReady('key-a')
    expect(await listed).toEqual(['from-b', 'no-key'])
    service.stop()
    await service.flushed()
    expect(declines).toEqual([])
    expect(service.store.answer('share-1')).toEqual({})
  })
})
