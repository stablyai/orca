import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRelayInfo } from '../../../daemon/protocol/daemon-provider-relay-protocol'
import { ProviderRelayHost } from '../../../daemon/provider-relay/provider-relay-host'
import type { DaemonClient } from '../../../daemon/transport/client/daemon-client'
import { installProviderRelayRoute } from '../../../provider-relay/provider-relay-route'
import { KeptProviderRelayUnreachableError } from '../../../provider-relay/provider-relay-kept-rebind'
import {
  emptyChatFolder,
  recordChatFolderRelay,
  sweepChatFoldersSoon
} from '../acp-chat-temp-folders'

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
  vi.useRealTimers()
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

  it('protects preparing chat folders via reservedChatKeys without synthetic relay IDs, adopts real IDs after spawn, and cleans up after disconnect', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const runtimeDir = await mkdtemp(join(tmpdir(), 'relay-host-pending-'))
    const tempRoot = await mkdtemp(join(tmpdir(), 'acp-pending-sweep-'))
    const folderA = join(tempRoot, 'aaaa000011112222')
    const folderB = join(tempRoot, 'bbbb000011112222')
    await mkdir(folderA, { recursive: true })
    await writeFile(join(folderA, '.orca-chat'), 'preparing-chat-a')
    await writeFile(join(folderA, 'agent.sock'), '')
    await mkdir(folderB, { recursive: true })
    await writeFile(join(folderB, '.orca-chat'), 'disconnecting-chat-b')
    await writeFile(join(folderB, 'agent.sock'), '')

    let releasePrepare!: () => void
    const prepareGate = new Promise<void>((resolve) => {
      releasePrepare = resolve
    })

    const host = new ProviderRelayHost({
      runtimeDir,
      appVersion: 'test',
      entryPath: null,
      daemonInstance: 'daemon-pending-1',
      platform: 'darwin',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => {
        await prepareGate
        return {
          directory: runtimeDir,
          spawn: () => {
            const child = Object.assign(new EventEmitter(), {
              pid: 42424,
              stdout: new EventEmitter(),
              stderr: new EventEmitter(),
              stdin: Object.assign(new EventEmitter(), { write: () => true, end: () => {} }),
              ready: Promise.resolve(),
              kill: () => true
            })
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake managed process implements only members read by ProviderRelay
            return {
              child,
              rootVerdict: 'live' as const,
              supervised: false,
              onExit: () => () => {},
              close: async () => ({ root: 'exited' as const, survivors: [] })
            } as never
          },
          reaper: () =>
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake reaper implements only terminate used by ProviderRelay
            ({
              terminate: async () => ({ root: 'exited' as const, survivors: [] })
            }) as never
        }
      }
    })

    let listCalls = 0
    const daemonClient = {
      isConnected: () => true,
      ensureConnectedWithin: async () => {},
      getDaemonIdentity: () => ({ providerRelay: true, launchNonce: 'daemon-pending-1' }),
      onEvent: () => () => {},
      onDisconnected: () => () => {},
      request: async (_type: string, payload?: { relayIds?: string[]; chatKeys?: string[] }) => {
        listCalls += 1
        return {
          ...host.list(payload?.relayIds, payload?.chatKeys),
          daemonInstance: 'daemon-pending-1',
          listsChats: true as const
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements only DaemonClient members used by relay listing
    const client = daemonClient as unknown as DaemonClient
    installProviderRelayRoute({
      current: async () => client,
      all: async () => [client],
      appVersion: 'test',
      idleStopMs: () => null
    })

    const spec = {
      command: process.execPath,
      args: ['-e', '0'],
      cwd: runtimeDir,
      env: {},
      ownerExecutable: join(runtimeDir, 'orca-provider-exec')
    }
    const spawnA = host.spawn(
      spec,
      'preparing-chat-a',
      undefined,
      'antigravity',
      undefined,
      undefined,
      'client-a'
    )
    const spawnB = host.spawn(
      spec,
      'disconnecting-chat-b',
      undefined,
      'antigravity',
      undefined,
      undefined,
      'client-b'
    )

    // During prepare(): list emits NO synthetic relay rows, only reservedChatKeys.
    const listedWhilePreparing = host.list(undefined, ['preparing-chat-a', 'disconnecting-chat-b'])
    expect(listedWhilePreparing.relays).toEqual([])
    expect(listedWhilePreparing.reservedChatKeys?.sort()).toEqual([
      'disconnecting-chat-b',
      'preparing-chat-a'
    ])

    // emptyChatFolder fails closed while preparing.
    await expect(emptyChatFolder(folderA, 'preparing-chat-a')).rejects.toBeInstanceOf(
      KeptProviderRelayUnreachableError
    )

    // Sweep skips deleting both folders and writes NO relay ID to `.orca-chat`.
    sweepChatFoldersSoon(tempRoot)
    await vi.waitFor(() => expect(listCalls).toBeGreaterThanOrEqual(2))
    await expect(stat(folderA)).resolves.toBeDefined()
    await expect(stat(folderB)).resolves.toBeDefined()
    expect(await readFile(join(folderA, '.orca-chat'), 'utf8')).toBe('preparing-chat-a')
    expect(await readFile(join(folderB, '.orca-chat'), 'utf8')).toBe('disconnecting-chat-b')

    // Client B disconnects before prepare finishes -> reservation releases immediately.
    host.cancelSpawnsForClient('client-b')
    expect(
      host.list(undefined, ['preparing-chat-a', 'disconnecting-chat-b']).reservedChatKeys
    ).toEqual(['preparing-chat-a'])

    // Finish prepare(): A spawns a real relay, B is refused.
    releasePrepare()
    const [resultA, resultB] = await Promise.all([spawnA, spawnB])
    expect('relayId' in resultA).toBe(true)
    expect(resultB).toEqual({ refused: 'unavailable' })
    const realRelayId = 'relayId' in resultA ? resultA.relayId : ''

    // Next sweep adopts A's real relay ID, keeps A's live folder, and deletes orphaned folder B.
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1)
    sweepChatFoldersSoon(tempRoot)
    await vi.waitFor(async () => {
      expect(await readFile(join(folderA, '.orca-chat'), 'utf8')).toBe(
        `preparing-chat-a\n${realRelayId}`
      )
      await expect(stat(folderB)).rejects.toThrow()
    })
    await expect(stat(folderA)).resolves.toBeDefined()

    await host.dispose()
    await rm(runtimeDir, { recursive: true, force: true })
    await rm(tempRoot, { recursive: true, force: true })
  })

  it('cancels a relay if its client disconnects while managed.child.ready is awaiting', async () => {
    const runtimeDir = await mkdtemp(join(tmpdir(), 'relay-host-ready-cancel-'))
    let releaseReady!: () => void
    const readyGate = new Promise<void>((resolve) => {
      releaseReady = resolve
    })
    const host = new ProviderRelayHost({
      runtimeDir,
      appVersion: 'test',
      entryPath: null,
      daemonInstance: 'daemon-ready-cancel',
      platform: 'darwin',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: runtimeDir,
        spawn: () => {
          const child = Object.assign(new EventEmitter(), {
            pid: 51515,
            stdout: new EventEmitter(),
            stderr: new EventEmitter(),
            stdin: Object.assign(new EventEmitter(), { write: () => true, end: () => {} }),
            ready: readyGate,
            kill: () => true
          })
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake managed process implements members read by ProviderRelay
          return {
            child,
            rootVerdict: 'live' as const,
            supervised: false,
            onExit: () => () => {},
            close: async () => ({ root: 'exited' as const, survivors: [] })
          } as never
        },
        reaper: () =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake reaper implements terminate
          ({ terminate: async () => ({ root: 'exited' as const, survivors: [] }) }) as never
      })
    })
    const spawnPromise = host.spawn(
      {
        command: process.execPath,
        args: ['-e', '0'],
        cwd: runtimeDir,
        env: {},
        ownerExecutable: join(runtimeDir, 'orca-provider-exec')
      },
      'ready-cancel-chat',
      undefined,
      'antigravity',
      undefined,
      undefined,
      'client-ready-cancel'
    )
    await vi.waitFor(() => expect(host.liveCount).toBe(1))
    host.cancelSpawnsForClient('client-ready-cancel')
    releaseReady()
    await expect(spawnPromise).resolves.toEqual({ refused: 'unavailable' })
    expect(host.liveCount).toBe(0)
    await host.dispose()
    await rm(runtimeDir, { recursive: true, force: true })
  })

  it('fences stale recordChatFolderRelay writes across emptyChatFolder so an old relay never overwrites a new one', async () => {
    const root = await mkdtemp(join(tmpdir(), 'acp-owner-fence-'))
    const folder = join(root, 'cccc000011112222')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, '.orca-chat'), 'fenced-chat')

    const all: ProviderRelayInfo[] = []
    const current = healthyDaemonClient(all)
    installProviderRelayRoute({
      current: async () => current,
      all: async () => [current],
      appVersion: 'test',
      idleStopMs: () => null
    })

    // Fire an unawaited old-relay write, immediately empty for a fresh launch, then record r-new.
    const staleWrite = recordChatFolderRelay(folder, 'fenced-chat', 'r-old')
    await expect(emptyChatFolder(folder, 'fenced-chat')).resolves.toBe(true)
    await recordChatFolderRelay(folder, 'fenced-chat', 'r-new')
    await staleWrite

    expect(await readFile(join(folder, '.orca-chat'), 'utf8')).toBe('fenced-chat\nr-new')
    await rm(root, { recursive: true, force: true })
  })
})
