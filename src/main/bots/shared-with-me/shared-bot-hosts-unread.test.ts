import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SharedBotHosts } from './shared-bot-hosts'
import { SHARED_BOT_HOSTS_FILENAME } from './shared-bot-host-store'
import type { MineShare } from './shared-bot-pairing'
import type { SharedBotsCloud } from './shared-bots-cloud'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

function share(overrides: Partial<MineShare> = {}): MineShare {
  return {
    shareId: 'share-1',
    botId: 'bot-1',
    botName: 'Ivy',
    ownerName: 'Jin',
    hostOnline: false,
    state: 'ready',
    held: [],
    ...overrides
  }
}

/** The service over a shared agents file another build wrote, and what it told the cloud. */
function hostsOver(file: unknown, shares: MineShare[]) {
  const dir = mkdtempSync(join(tmpdir(), 'shared-bot-hosts-unread-'))
  dirs.push(dir)
  const text = JSON.stringify(file)
  writeFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), text)
  const accepts: string[] = []
  const declines: string[] = []
  const cloud: SharedBotsCloud = {
    mine: async () => ({ ok: true, value: { v: 1, shares } }),
    accept: async (shareId) => {
      accepts.push(shareId)
      return { ok: true, value: { status: 'queued' } }
    },
    decline: async (shareId) => {
      declines.push(shareId)
      return { ok: true, value: { status: 'declined' } }
    },
    hold: async () => ({ ok: true, value: { status: 'held' } })
  }
  const service = new SharedBotHosts({
    userDataPath: dir,
    account: () => 'ada',
    cloud: () => cloud,
    publish: () => {},
    now: () => 0
  })
  const onDisk = () => readFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), 'utf8')
  return { service, accepts, declines, text, onDisk }
}

describe('shares another build keeps on this computer', () => {
  it("are left alone while the whole file is one this build can't read", async () => {
    const { service, accepts, declines, text, onDisk } = hostsOver(
      { v: 2, futureShares: [{ shareId: 'share-1' }] },
      [share(), share({ shareId: 'share-2', botId: 'bot-2', state: 'needs-accept' })]
    )
    await service.refresh()

    expect(service.listed()).toEqual([])
    expect(service.state().requests).toEqual([])
    expect(await service.accept('share-2')).toBe(false)
    expect(await service.decline('share-2')).toBe(false)
    service.stop()
    await service.flushed()

    expect({ accepts, declines, file: onDisk() }).toEqual({ accepts: [], declines: [], file: text })
  })

  it('are never accepted or declined from this build', async () => {
    const unread = { shareId: 'share-1', futureShape: true }
    const { service, accepts, declines, onDisk } = hostsOver(
      { v: 1, shares: [unread], declined: [] },
      [share({ state: 'needs-accept' })]
    )
    await service.refresh()

    expect(await service.accept('share-1')).toBe(false)
    expect(await service.decline('share-1')).toBe(false)
    service.stop()
    await service.flushed()

    expect({ accepts, declines, file: JSON.parse(onDisk()) }).toEqual({
      accepts: [],
      declines: [],
      file: { v: 1, shares: [unread], declined: [], unreadOwners: { 'share-1': 'ada' } }
    })
  })
})
