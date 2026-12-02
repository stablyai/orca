// Guards PR #52840: a leftover chat folder's sweep asks each daemon about its own agent's relay, so
// a daemon that ignores the chat filter still answers with one row, however many relays it runs.
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRelayInfo } from '../../../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../../../daemon/transport/client/daemon-client'
import { nativeChatScratchFolderName } from '../../../native-chat/conversation-files/native-chat-scratch-folder'
import { installProviderRelayRoute } from '../../../provider-relay/provider-relay-route'
import { acpPrivateTempConnect } from '../acp-private-temp'
import { UNREADABLE_RETRY_BATCH, sweepChatFoldersSoon } from '../acp-chat-temp-folders'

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
      const first = await launch(`launch-${relays}-0`)
      await vi.waitFor(() => expect(daemon.lists).toBe(1))
      // Each sweep five minutes apart while the kept agent runs: one row each, and its folder stays.
      for (let sweep = 2; sweep <= 4; sweep++) {
        vi.setSystemTime(Date.now() + 5 * MINUTE + 1)
        await launch(`launch-${relays}-${sweep}`)
        await vi.waitFor(() => expect(daemon.lists).toBe(sweep))
      }
      expect(daemon.rows).toBe(rows)
      await expect(stat(kept)).resolves.toBeDefined()
      await expect(readFile(join(kept, '.orca-chat'), 'utf8')).resolves.toBe('kept-chat\nrelay-7')
      // Once its agent has exited, the next sweep removes the folder.
      daemon.all[7].exit = { code: 0, signal: null }
      vi.setSystemTime(Date.now() + 5 * MINUTE + 1)
      await launch(`launch-${relays}-last`)
      await vi.waitFor(() => expect(stat(kept)).rejects.toThrow())
      await rm(data, { recursive: true, force: true })
      const root = dirname(first.env.TMPDIR)
      if (!root.startsWith(data)) {
        await rm(root, { recursive: true, force: true })
      }
    }
  )

  it('retries 1,000 unreadable .orca-chat folders in bounded 64-item round-robin chunks without re-listing root or dropping entries', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const daemon = relayIdDaemon(0)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements every DaemonClient member the lookup calls.
    const client = daemon as unknown as DaemonClient
    installProviderRelayRoute({
      current: async () => client,
      all: async () => [client],
      appVersion: 'test',
      idleStopMs: () => null
    })

    const root = await mkdtemp(join(tmpdir(), 'agy-unreadable-rr-'))
    const total = 1_000
    const names = Array.from({ length: total }, (_, i) => i.toString(16).padStart(16, '0'))
    for (const name of names) {
      // A directory at `.orca-chat` makes readFile fail with EISDIR on every platform.
      await mkdir(join(root, name, '.orca-chat'), { recursive: true })
    }
    const sentinel = join(root, 'ffffffffffffffff')
    await mkdir(sentinel, { recursive: true })
    await writeFile(join(sentinel, '.orca-chat'), 'sentinel-orphan')

    // Sweep 1: lists root once, deletes the readable sentinel, and records all 1,000 unreadable folders.
    sweepChatFoldersSoon(root)
    await vi.waitFor(() => expect(stat(sentinel)).rejects.toThrow())
    expect((await readdir(root)).length).toBe(total)

    // Delete 10 folders externally (ENOENT pruning) and make the remaining 990 readable.
    for (let i = 0; i < 10; i += 1) {
      await rm(join(root, names[i]), { recursive: true, force: true })
    }
    for (let i = 10; i < total; i += 1) {
      const ownerPath = join(root, names[i], '.orca-chat')
      await rm(ownerPath, { recursive: true, force: true })
      await writeFile(ownerPath, `orphan-chat-${i}`)
    }

    // Successive sweeps each process at most UNREADABLE_RETRY_BATCH (64) unreadable folders and
    // together recover and clean all 1,000 folders with 0 drops.
    const maxSweeps = Math.ceil(total / UNREADABLE_RETRY_BATCH) + 2
    let sweepsRun = 0
    for (let sweep = 0; sweep < maxSweeps; sweep += 1) {
      const before = (await readdir(root)).length
      if (before === 0) {
        break
      }
      sweepsRun += 1
      vi.setSystemTime(Date.now() + 5 * MINUTE + 1)
      sweepChatFoldersSoon(root)
      await vi.waitFor(async () => {
        const after = (await readdir(root)).length
        expect(after).toBeLessThan(before)
      })
      const after = (await readdir(root)).length
      expect(before - after).toBeLessThanOrEqual(UNREADABLE_RETRY_BATCH)
    }

    expect(sweepsRun).toBeGreaterThanOrEqual(Math.ceil(990 / UNREADABLE_RETRY_BATCH))
    expect(await readdir(root)).toEqual([])
    await rm(root, { recursive: true, force: true })
  })
})
