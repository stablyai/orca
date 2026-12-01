import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ProviderRelayInfo } from '../../../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../../../daemon/transport/client/daemon-client'
import { installProviderRelayRoute } from '../../../provider-relay/provider-relay-route'
import { KeptProviderRelayUnreachableError } from '../../../provider-relay/provider-relay-kept-rebind'
import { emptyChatFolder } from '../acp-chat-temp-folders'

const relayInfo = (index: number, chatKey = `chat-${index}`): ProviderRelayInfo => ({
  relayId: `relay-${index}`,
  chatKey,
  agent: 'antigravity',
  pid: 1000 + index,
  spawnedAtMs: 1,
  attached: false,
  exit: null,
  nextSeq: 1,
  ackedSeq: 0,
  pendingCount: 0
})

function healthyDaemonClient(
  all: ProviderRelayInfo[],
  onRows?: (count: number) => void
): DaemonClient {
  const daemon = {
    isConnected: () => true,
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({ providerRelay: true }),
    onEvent: () => () => {},
    request: async (_type: string, payload?: { relayIds?: string[]; chatKeys?: string[] }) => {
      const listed = payload?.relayIds
        ? all.filter((info) => payload.relayIds!.includes(info.relayId))
        : payload?.chatKeys
          ? all.filter((info) => payload.chatKeys!.includes(info.chatKey))
          : all
      onRows?.(listed.length)
      return { relays: listed }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements only the DaemonClient members used by relay listing.
  return daemon as unknown as DaemonClient
}

function offlineDaemonClient(): DaemonClient {
  const daemon = {
    isConnected: () => false,
    ensureConnectedWithin: async () => {
      throw new Error('offline')
    },
    getDaemonIdentity: () => null,
    onEvent: () => () => {},
    request: async () => {
      throw new Error('offline')
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements only the DaemonClient members used by relay listing.
  return daemon as unknown as DaemonClient
}

afterEach(() => {
  installProviderRelayRoute(null)
})

describe('emptyChatFolder live-relay guard', () => {
  it('refuses to empty a folder whose chat has a live relay on a healthy daemon, and allows emptying when absent', async () => {
    const all = [relayInfo(999, 'live-chat')]
    const current = healthyDaemonClient(all)
    installProviderRelayRoute({
      current: async () => current,
      all: async () => [current],
      appVersion: 'test',
      idleStopMs: () => null
    })

    const root = await mkdtemp(join(tmpdir(), 'acp-owner-live-'))
    const folder = join(root, '0123456789abcdef')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, '.orca-chat'), 'live-chat')
    await writeFile(join(folder, 'agent.sock'), '')

    // Must fail strictly because running.has('live-chat') is true (no offline daemon present).
    await expect(emptyChatFolder(folder, 'live-chat')).rejects.toBeInstanceOf(
      KeptProviderRelayUnreachableError
    )
    expect((await readdir(folder)).sort()).toEqual(['.orca-chat', 'agent.sock'])

    // Control: once the live relay is gone, the folder is emptied cleanly.
    all.length = 0
    await expect(emptyChatFolder(folder, 'live-chat')).resolves.toBe(true)
    expect(await readdir(folder)).toEqual(['.orca-chat'])

    await rm(root, { recursive: true, force: true })
  })

  it('queries by recorded relayId in O(1) when all daemons answer, and fails closed if any daemon is offline', async () => {
    const all = Array.from({ length: 100 }, (_, i) => relayInfo(i))
    let rowsReturned = 0
    const current = healthyDaemonClient(all, (count) => {
      rowsReturned += count
    })
    installProviderRelayRoute({
      current: async () => current,
      all: async () => [current],
      appVersion: 'test',
      idleStopMs: () => null
    })

    const root = await mkdtemp(join(tmpdir(), 'acp-owner-guard-'))
    const folder = join(root, '0123456789abcdef')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, '.orca-chat'), 'ended-chat\nrelay-gone')
    await writeFile(join(folder, 'stale.sock'), '')

    await expect(emptyChatFolder(folder, 'ended-chat')).resolves.toBe(true)
    expect(rowsReturned).toBe(0)
    expect(await readdir(folder)).toEqual(['.orca-chat'])

    // Even with a recorded relayId, an offline daemon generation must fail closed because
    // recordChatFolderRelay can land before durable placement.
    const other = offlineDaemonClient()
    installProviderRelayRoute({
      current: async () => current,
      all: async () => [current, other],
      appVersion: 'test',
      idleStopMs: () => null
    })
    await writeFile(join(folder, '.orca-chat'), 'recorded-chat\nrelay-old')
    await writeFile(join(folder, 'agent.sock'), '')
    await expect(emptyChatFolder(folder, 'recorded-chat')).rejects.toBeInstanceOf(
      KeptProviderRelayUnreachableError
    )
    expect((await readdir(folder)).sort()).toEqual(['.orca-chat', 'agent.sock'])

    // An unplaced owner (no relayId) also fails closed when another daemon generation is offline.
    await writeFile(join(folder, '.orca-chat'), 'unplaced-chat')
    await expect(emptyChatFolder(folder, 'unplaced-chat')).rejects.toBeInstanceOf(
      KeptProviderRelayUnreachableError
    )
    expect((await readdir(folder)).sort()).toEqual(['.orca-chat', 'agent.sock'])

    await rm(root, { recursive: true, force: true })
  })
})
