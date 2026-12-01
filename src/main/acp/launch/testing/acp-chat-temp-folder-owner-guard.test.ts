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

afterEach(() => {
  installProviderRelayRoute(null)
})

describe('emptyChatFolder live-relay guard', () => {
  it('queries by recorded relayId without blocking on an unrelated offline daemon', async () => {
    const all = Array.from({ length: 100 }, (_, i) => relayInfo(i))
    let rowsReturned = 0
    const healthyDaemon = {
      isConnected: () => true,
      ensureConnectedWithin: async () => {},
      getDaemonIdentity: () => ({ providerRelay: true }),
      onEvent: () => () => {},
      request: async (_type: string, payload?: { relayIds?: string[] }) => {
        const named = payload?.relayIds
        const listed = named ? all.filter((info) => named.includes(info.relayId)) : all
        rowsReturned += listed.length
        return { relays: listed }
      }
    }
    const unreachableOtherDaemon = {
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
    const current = healthyDaemon as unknown as DaemonClient
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements only the DaemonClient members used by relay listing.
    const other = unreachableOtherDaemon as unknown as DaemonClient
    installProviderRelayRoute({
      current: async () => current,
      all: async () => [current, other],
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

    // A chat with a live relay on the current daemon (no relayId yet) is refused and preserved.
    all.push(relayInfo(999, 'live-chat'))
    await writeFile(join(folder, '.orca-chat'), 'live-chat')
    await writeFile(join(folder, 'agent.sock'), '')
    await expect(emptyChatFolder(folder, 'live-chat')).rejects.toBeInstanceOf(
      KeptProviderRelayUnreachableError
    )
    expect((await readdir(folder)).sort()).toEqual(['.orca-chat', 'agent.sock'])

    // An unplaced owner (no relayId) fails closed when another daemon generation is offline.
    await writeFile(join(folder, '.orca-chat'), 'unplaced-chat')
    await expect(emptyChatFolder(folder, 'unplaced-chat')).rejects.toBeInstanceOf(
      KeptProviderRelayUnreachableError
    )
    expect((await readdir(folder)).sort()).toEqual(['.orca-chat', 'agent.sock'])

    await rm(root, { recursive: true, force: true })
  })
})
