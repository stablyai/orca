// Guards PR #52840: a leftover chat folder's sweep asks each daemon about its own agent's relay, so
// a daemon that ignores the chat filter still answers with one row, however many relays it runs.
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const fsCounts = vi.hoisted(() => ({
  rootReads: new Map<string, number>(),
  ownerReads: new Map<string, number>()
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const readdir = (...args: unknown[]) => {
    const key = String(args[0])
    fsCounts.rootReads.set(key, (fsCounts.rootReads.get(key) ?? 0) + 1)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forwarding wrapper preserves node:fs/promises.readdir overloads.
    return (actual.readdir as (...a: unknown[]) => unknown)(...args)
  }
  const readFileWrapped = (...args: unknown[]) => {
    const key = String(args[0])
    if (key.endsWith('.orca-chat')) {
      fsCounts.ownerReads.set(key, (fsCounts.ownerReads.get(key) ?? 0) + 1)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forwarding wrapper preserves node:fs/promises.readFile overloads.
    return (actual.readFile as (...a: unknown[]) => unknown)(...args)
  }
  return {
    ...actual,
    readdir,
    readFile: readFileWrapped
  }
})

import type { ProviderRelayInfo } from '../../../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../../../daemon/transport/client/daemon-client'
import { nativeChatScratchFolderName } from '../../../native-chat/conversation-files/native-chat-scratch-folder'
import { installProviderRelayRoute } from '../../../provider-relay/provider-relay-route'
import { acpPrivateTempConnect } from '../acp-private-temp'

const MINUTE = 60_000

const relay = (index: number): ProviderRelayInfo => ({
  relayId: `relay-${index}`,
  chatKey: index === 7 ? 'kept-chat' : `chat-${index}`,
  agent: 'antigravity',
  pid: 1000 + index,
  spawnedAtMs: 0,
  attached: false,
  exit: null,
  nextSeq: 1,
  ackedSeq: 0,
  pendingCount: 0
})

/** A daemon from before the chat filter: it honors `relayIds` alone and counts the rows it sends. */
function relayIdDaemon(relays: number) {
  const all = Array.from({ length: relays }, (_, index) => relay(index))
  const daemon = {
    rows: 0,
    lists: 0,
    all,
    isConnected: () => true,
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({ providerRelay: true }),
    onEvent: () => () => {},
    request: async (_type: string, payload?: { relayIds?: string[] }) => {
      const named = payload?.relayIds
      const listed = named ? all.filter((info) => named.includes(info.relayId)) : all
      daemon.lists += 1
      daemon.rows += listed.length
      return { relays: listed }
    }
  }
  return daemon
}

afterEach(() => {
  vi.useRealTimers()
  installProviderRelayRoute(null)
})

describe('chat temp folder sweeps', () => {
  it.each([
    [100, 'kept-chat\nrelay-7', 4],
    [1_000, 'kept-chat\nrelay-7', 4],
    // An owner whose relay record was cut short: one full answer, then its relay alone.
    [100, 'kept-chat', 100 + 3],
    [1_000, 'kept-chat', 1_000 + 3]
  ])(
    'ask a daemon with %i relays about a leftover folder owned as %j by its relay after at most one full answer',
    async (relays, owner, rows) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      let now = 1_700_000_000_000
      vi.setSystemTime(now)
      const daemon = relayIdDaemon(relays)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements every DaemonClient member the lookup calls.
      const client = daemon as unknown as DaemonClient
      installProviderRelayRoute({
        current: async () => client,
        all: async () => [client],
        appVersion: 'test',
        idleStopMs: () => null
      })
      const data = await mkdtemp(join(tmpdir(), 'agy-sweep-'))
      const kept = join(
        data,
        'acp-temp',
        'antigravity',
        nativeChatScratchFolderName('kept-chat').slice(0, 16)
      )
      await mkdir(kept, { recursive: true })
      await writeFile(join(kept, '.orca-chat'), owner)
      const launch = (sessionId: string) =>
        acpPrivateTempConnect(
          { spec: { agent: 'antigravity' }, dataDirectory: data, connect: () => ({ onExit() {} }) },
          () => {},
          sessionId
        )
      const flushSweep = async () => {
        for (let i = 0; i < 4; i += 1) {
          await new Promise((resolve) => setImmediate(resolve))
        }
      }
      const first = await launch(`launch-${relays}-0`)
      await vi.waitFor(() => expect(daemon.lists).toBe(1))
      await flushSweep()
      // Each sweep five minutes apart while the kept agent runs: one row each, and its folder stays.
      for (let sweep = 2; sweep <= 4; sweep++) {
        now += 6 * MINUTE
        vi.setSystemTime(now)
        await launch(`launch-${relays}-${sweep}`)
        await vi.waitFor(() => expect(daemon.lists).toBe(sweep))
        await flushSweep()
      }
      expect(daemon.rows).toBe(rows)
      await expect(stat(kept)).resolves.toBeDefined()
      await expect(readFile(join(kept, '.orca-chat'), 'utf8')).resolves.toBe('kept-chat\nrelay-7')
      // Once its agent has exited, the next sweep removes the folder.
      daemon.all[7].exit = { code: 0, signal: null }
      now += 6 * MINUTE
      vi.setSystemTime(now)
      await launch(`launch-${relays}-last`)
      await vi.waitFor(() => expect(stat(kept)).rejects.toThrow())
      await rm(data, { recursive: true, force: true })
      const root = dirname(first.env.TMPDIR)
      if (!root.startsWith(data)) {
        await rm(root, { recursive: true, force: true })
      }
    }
  )

  it.each([100, 1_000])(
    'does not re-list a root with %i healthy folders when one .orca-chat owner is unreadable',
    async (healthyCount) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      let now = 1_700_000_000_000
      vi.setSystemTime(now)
      const allRelays = Array.from({ length: healthyCount }, (_, i): ProviderRelayInfo => ({
        relayId: `kept-relay-${i}`,
        chatKey: `kept-chat-${i}`,
        agent: 'acp:antigravity',
        pid: 2000 + i,
        spawnedAtMs: 0,
        attached: false,
        exit: null,
        nextSeq: 1,
        ackedSeq: 0,
        pendingCount: 0
      }))
      const daemon = {
        lists: 0,
        isConnected: () => true,
        ensureConnectedWithin: async () => {},
        getDaemonIdentity: () => ({ providerRelay: true }),
        onEvent: () => () => {},
        request: async (_type: string, payload?: { relayIds?: string[]; chatKeys?: string[] }) => {
          daemon.lists += 1
          const relays = payload?.relayIds
            ? allRelays.filter((info) => payload.relayIds!.includes(info.relayId))
            : payload?.chatKeys
              ? allRelays.filter((info) => payload.chatKeys!.includes(info.chatKey))
              : allRelays
          return { relays, listsChats: true }
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements DaemonClient members used by running-chats lookup.
      const client = daemon as unknown as DaemonClient
      installProviderRelayRoute({
        current: async () => client,
        all: async () => [client],
        appVersion: 'test',
        idleStopMs: () => null
      })

      const data = await mkdtemp(join(tmpdir(), `agy-unreadable-${healthyCount}-`))
      const keptRoot = join(data, 'acp-kept-temp', 'antigravity')
      await mkdir(keptRoot, { recursive: true })
      for (let i = 0; i < healthyCount; i += 1) {
        const dir = join(keptRoot, nativeChatScratchFolderName(`kept-chat-${i}`).slice(0, 16))
        await mkdir(dir, { recursive: true })
        await writeFile(join(dir, '.orca-chat'), `kept-chat-${i}\nkept-relay-${i}`)
      }
      const unreadableDir = join(
        keptRoot,
        nativeChatScratchFolderName('unreadable-chat').slice(0, 16)
      )
      const unreadableOwner = join(unreadableDir, '.orca-chat')
      // A directory makes .orca-chat unreadable on every platform.
      await mkdir(unreadableOwner, { recursive: true })

      fsCounts.rootReads.clear()
      fsCounts.ownerReads.clear()
      const launch = (sessionId: string) =>
        acpPrivateTempConnect(
          { spec: { agent: 'antigravity' }, dataDirectory: data, connect: () => ({ onExit() {} }) },
          () => {},
          sessionId
        )

      const flushSweep = async () => {
        for (let i = 0; i < 4; i += 1) {
          await new Promise((resolve) => setImmediate(resolve))
        }
      }
      const first = await launch(`scan-${healthyCount}-0`)
      await vi.waitFor(() => expect(daemon.lists).toBe(1))
      await flushSweep()
      const rootListsAfterFirst = fsCounts.rootReads.get(keptRoot) ?? 0
      const unreadableReadsAfterFirst = fsCounts.ownerReads.get(unreadableOwner) ?? 0
      expect(rootListsAfterFirst).toBeGreaterThanOrEqual(1)
      expect(unreadableReadsAfterFirst).toBe(1)

      // Subsequent sweeps 5 minutes apart must NOT re-list keptRoot, and retry only unreadableOwner.
      for (let sweep = 2; sweep <= 3; sweep += 1) {
        now += 6 * MINUTE
        vi.setSystemTime(now)
        await launch(`scan-${healthyCount}-${sweep}`)
        await vi.waitFor(() => expect(daemon.lists).toBe(sweep))
        await flushSweep()
      }
      expect(fsCounts.rootReads.get(keptRoot)).toBe(rootListsAfterFirst)
      expect(fsCounts.ownerReads.get(unreadableOwner)).toBe(unreadableReadsAfterFirst + 2)

      // Restoring readability removes the now-unkept folder without re-listing keptRoot.
      await rm(unreadableOwner, { recursive: true })
      await writeFile(unreadableOwner, 'gone-chat')
      now += 6 * MINUTE
      vi.setSystemTime(now)
      await launch(`scan-${healthyCount}-restore`)
      await vi.waitFor(() => expect(stat(unreadableDir)).rejects.toThrow())
      expect(fsCounts.rootReads.get(keptRoot)).toBe(rootListsAfterFirst)

      await rm(data, { recursive: true, force: true })
      const root = dirname(first.env.TMPDIR)
      if (!root.startsWith(data)) {
        await rm(root, { recursive: true, force: true })
      }
    }
  )
})
