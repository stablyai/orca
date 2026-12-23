import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { AESEncryptionKey } from 'expo-crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  openDeviceStoreValue,
  sealDeviceStoreValue,
  type DeviceStoreTable
} from '../device-store/device-store-seal'
import { DEVICE_STORE_MAX_VALUE_LENGTH } from '../device-store/device-store-value-codec'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { KeptServerBotStore } from './kept-server-bot-store'
import { noteListedBots, useBotAvatarUpload } from './bot-avatar-uploads'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function createFakeSealedStore() {
  const keyPromise = AESEncryptionKey.generate()
  const entries = new Map<string, Uint8Array>()
  const rawOverrides = new Map<string, string>()
  const slot = (hostId: string, table: DeviceStoreTable, key: string) =>
    `${hostId}\0${table}\0${key}`
  let pauseNextRead: ReturnType<typeof deferred<void>> | null = null
  let pauseNextWrite: ReturnType<typeof deferred<void>> | null = null
  let queue: Promise<unknown> = Promise.resolve()
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task)
    queue = run.catch(() => undefined)
    return run
  }
  const fake = {
    throwOnAccess: false,
    pauseRead: (gate: ReturnType<typeof deferred<void>>) => {
      pauseNextRead = gate
    },
    pauseWrite: (gate: ReturnType<typeof deferred<void>>) => {
      pauseNextWrite = gate
    },
    seedRaw: (hostId: string, key: string, raw: string) => {
      rawOverrides.set(slot(hostId, 'cache', key), raw)
    },
    wipeHost(hostId: string) {
      const prefix = `${hostId}\0`
      for (const map of [entries, rawOverrides] as const) {
        for (const k of map.keys()) {
          if (k.startsWith(prefix)) {
            map.delete(k)
          }
        }
      }
    },
    store: {
      read(hostId, table, keys) {
        return enqueue(async () => {
          if (pauseNextRead) {
            const gate = pauseNextRead
            pauseNextRead = null
            await gate.promise
          }
          if (fake.throwOnAccess) {
            throw new Error('store read failed')
          }
          const key = await keyPromise
          const values = await Promise.all(
            keys.map(async (k) => {
              const at = slot(hostId, table, k)
              const raw = rawOverrides.get(at)
              if (raw !== undefined) {
                return raw
              }
              const bytes = entries.get(at)
              return bytes ? openDeviceStoreValue(key, { hostId, table, key: k }, bytes) : null
            })
          )
          return { status: 'ok', values } as const
        })
      },
      write(hostId, table, ops) {
        return enqueue(async () => {
          if (pauseNextWrite) {
            const gate = pauseNextWrite
            pauseNextWrite = null
            await gate.promise
          }
          if (fake.throwOnAccess) {
            throw new Error('store write failed')
          }
          const key = await keyPromise
          for (const op of ops) {
            const at = slot(hostId, table, op.key)
            rawOverrides.delete(at)
            if (op.value === null) {
              entries.delete(at)
            } else {
              entries.set(
                at,
                await sealDeviceStoreValue(key, { hostId, table, key: op.key }, op.value)
              )
            }
          }
          return { written: true } as const
        })
      }
    } satisfies KeptServerBotStore
  }
  return fake
}

let activeStore: () => Promise<KeptServerBotStore | null> = async () => null

vi.mock('./kept-server-bot-store', () => ({ keptServerBotStore: () => activeStore() }))

async function freshProcess() {
  vi.resetModules()
  const [react, testRenderer, uploads, cache] = await Promise.all([
    import('react'),
    import('react-test-renderer'),
    import('./bot-avatar-uploads'),
    import('./bot-avatar-upload-device-cache')
  ])
  return { ...react, ...testRenderer, ...uploads, setBotAvatarRevoked: cache.setBotAvatarRevoked }
}

type Proc = Awaited<ReturnType<typeof freshProcess>>

async function mountAvatar(proc: Proc, botId: string, avatar: string, hostKey: string) {
  let latest: string | null = null
  function Avatar() {
    latest = proc.useBotAvatarUpload(botId, avatar, hostKey)
    return null
  }
  let renderer!: ReactTestRenderer
  proc.act(() => {
    renderer = proc.create(proc.createElement(Avatar))
  })
  await proc.act(async () => {})
  return { shown: () => latest, unmount: () => proc.act(() => renderer.unmount()) }
}

async function fetchIntoStore(
  hostKey: string,
  botId: string,
  avatar: string,
  png: string,
  reply?: { avatar?: string | null }
) {
  const proc = await freshProcess()
  const client = createFakeRpcClient()
  proc.noteListedBots(client, hostKey, [{ id: botId, avatar }])
  const view = await mountAvatar(proc, botId, avatar, hostKey)
  client.requests[0]?.resolve({
    id: botId,
    ok: true,
    result: reply ? { png, ...reply } : { png, avatar }
  })
  await proc.act(async () => {})
  const result = view.shown()
  view.unmount()
  return result
}

async function readCold(hostKey: string, botId: string, avatar: string) {
  const view = await mountAvatar(await freshProcess(), botId, avatar, hostKey)
  const result = view.shown()
  view.unmount()
  return result
}

// Over half the undrawn budget each, so two undrawn pictures can't both stay.
const PNG = 'A'.repeat(5 * 1024 * 1024)
const PICTURE = `data:image/png;base64,${PNG}`

beforeEach(() => {
  activeStore = async () => null
})

describe('bot avatar uploads', () => {
  it('keeps drawn pictures and reads an undrawn one again once it was dropped past the budget', async () => {
    const client = createFakeRpcClient()
    const shown = new Map<string, string | null>()
    function Avatar({ botId }: { botId: string }) {
      shown.set(botId, useBotAvatarUpload(botId, `upload:${botId}`, 'host-1'))
      return null
    }
    const settle = () => act(async () => {})
    const answerNext = async () => {
      await settle()
      client.requests.at(-1)?.resolve({ id: 'r', ok: true, result: { png: PNG } })
      await settle()
    }
    const reads = () =>
      ['a', 'b', 'c'].map(
        (botId) =>
          client.requests.filter(
            (request) => JSON.stringify(request.args[1]) === JSON.stringify({ botId })
          ).length
      )
    let renderer!: ReactTestRenderer
    // A new generation remounts every avatar in one commit.
    const draw = async (ids: string[], generation = 0) => {
      act(() =>
        renderer.update(
          createElement(
            'View',
            null,
            ids.map((id) => createElement(Avatar, { key: `${generation}:${id}`, botId: id }))
          )
        )
      )
      await settle()
    }
    noteListedBots(
      client,
      'host-1',
      ['a', 'b', 'c'].map((id) => ({ id, avatar: `upload:${id}` }))
    )
    act(() => {
      renderer = create(createElement('View'))
    })

    await draw(['a', 'b'])
    await answerNext()
    await answerNext()
    await draw(['b'])
    await draw(['b', 'c'])
    await answerNext()
    await draw(['b'])
    await draw(['a', 'b', 'c'])
    expect(shown.get('b')).toBe(PICTURE)
    expect(shown.get('c')).toBe(PICTURE)
    expect(reads()).toEqual([2, 1, 1])

    await answerNext()
    await draw(['a', 'b', 'c'], 1)
    expect([shown.get('a'), shown.get('b'), shown.get('c')]).toEqual([PICTURE, PICTURE, PICTURE])
    expect(reads()).toEqual([2, 1, 1])
    act(() => renderer.unmount())
  })

  it.each([
    ['listed after mount, A first', 'after', ['A', 'B']],
    ['listed after mount, B first', 'after', ['B', 'A']],
    ['listed before mount, A first', 'before', ['A', 'B']],
    ['listed before mount, B first', 'before', ['B', 'A']]
  ] as const)(
    'reads a shared bot id and version from each host only for its own key; no key draws none (%s)',
    async (_label, listing, order) => {
      const tag = `${listing}-${order.join('')}`
      const botId = `twin-${tag}`
      const hosts = {
        A: { key: `host-a-${tag}\nlocal`, client: createFakeRpcClient(), png: 'AAAA' },
        B: { key: `host-b-${tag}\nlocal`, client: createFakeRpcClient(), png: 'BBBB' }
      }
      const shown = new Map<string, string | null>()
      function Avatar({ name, hostKey }: { name: string; hostKey?: string }) {
        shown.set(name, useBotAvatarUpload(botId, 'upload:v1', hostKey))
        return null
      }
      const settle = () => act(async () => {})
      const list = (host: 'A' | 'B') =>
        noteListedBots(hosts[host].client, hosts[host].key, [{ id: botId, avatar: 'upload:v1' }])
      const answered = new Set<string>()
      const expectShown = () => {
        for (const host of ['A', 'B'] as const) {
          const picture = `data:image/png;base64,${hosts[host].png}`
          expect(shown.get(host)).toBe(answered.has(host) ? picture : null)
        }
        expect(shown.get('none')).toBeNull()
      }

      if (listing === 'before') {
        order.forEach(list)
      }
      let renderer!: ReactTestRenderer
      act(() => {
        renderer = create(
          createElement(
            'View',
            null,
            createElement(Avatar, { key: 'A', name: 'A', hostKey: hosts.A.key }),
            createElement(Avatar, { key: 'B', name: 'B', hostKey: hosts.B.key }),
            createElement(Avatar, { key: 'none', name: 'none' })
          )
        )
      })
      await settle()
      // Listed before mount, reads go one at a time in mount order; otherwise each waits for its own host.
      for (const host of listing === 'before' ? (['A', 'B'] as const) : order) {
        if (listing === 'after') {
          expect(hosts[host].client.requests).toHaveLength(0)
          list(host)
          await settle()
        }
        expect(hosts[host].client.requests.map((request) => request.args[1])).toEqual([{ botId }])
        hosts[host].client.requests[0]?.resolve({
          id: host,
          ok: true,
          result: { png: hosts[host].png }
        })
        answered.add(host)
        await settle()
        expectShown()
      }
      expect(hosts.A.client.requests).toHaveLength(1)
      expect(hosts.B.client.requests).toHaveLength(1)
      act(() => renderer.unmount())
    }
  )

  it('restores matching versions from device store and fetches newer versions drawn concurrently during hydrate', async () => {
    const fake = createFakeSealedStore()
    activeStore = async () => fake.store
    const hostKey = 'paired-1\nlocal'
    const botId = 'bot-versioned'

    expect(await fetchIntoStore(hostKey, botId, 'upload:v1', 'VjE=')).toBe(
      'data:image/png;base64,VjE='
    )
    expect(await readCold(hostKey, botId, 'upload:v1')).toBe('data:image/png;base64,VjE=')

    // List row asks v2 while room row asks cached v1 in one commit: v2 must still fetch and update disk.
    const proc = await freshProcess()
    const client = createFakeRpcClient()
    const shown = new Map<string, string | null>()
    function Row({ label, avatar }: { label: string; avatar: string }) {
      shown.set(label, proc.useBotAvatarUpload(botId, avatar, hostKey))
      return null
    }
    let renderer!: ReactTestRenderer
    proc.act(() => {
      renderer = proc.create(
        proc.createElement(
          'View',
          null,
          proc.createElement(Row, { key: 'list', label: 'list', avatar: 'upload:v2' }),
          proc.createElement(Row, { key: 'room', label: 'room', avatar: 'upload:v1' })
        )
      )
    })
    await proc.act(async () => {})
    expect(shown.get('room')).toBe('data:image/png;base64,VjE=')

    proc.noteListedBots(client, hostKey, [{ id: botId, avatar: 'upload:v2' }])
    await proc.act(async () => {})
    client.requests[0]?.resolve({
      id: 'r2',
      ok: true,
      result: { png: 'VjI=', avatar: 'upload:v2' }
    })
    await proc.act(async () => {})
    expect(shown.get('list')).toBe('data:image/png;base64,VjI=')
    proc.act(() => renderer.unmount())

    expect(await readCold(hostKey, botId, 'upload:v2')).toBe('data:image/png;base64,VjI=')

    // Host-returned label wins over stale requested label; older hosts omitting `avatar` skip disk writes.
    expect(
      await fetchIntoStore(hostKey, 'bot-relabeled', 'upload:v1', 'VjM=', { avatar: 'upload:v3' })
    ).toBe('data:image/png;base64,VjM=')
    expect(await readCold(hostKey, 'bot-relabeled', 'upload:v3')).toBe('data:image/png;base64,VjM=')
    expect(await readCold(hostKey, 'bot-relabeled', 'upload:v1')).toBeNull()
    expect(await fetchIntoStore(hostKey, 'bot-legacy', 'upload:v1', 'T0xE', {})).toBe(
      'data:image/png;base64,T0xE'
    )
    expect(await readCold(hostKey, 'bot-legacy', 'upload:v1')).toBeNull()

    // A slow disk hit for cached v1 must not overwrite an RPC reply that already answered v2.
    await fetchIntoStore(hostKey, 'bot-race', 'upload:v1', 'VjE=')
    const raceProc = await freshProcess()
    const raceClient = createFakeRpcClient()
    // Queue v2 in `waiting` while v1 is in memory, then evict memory past the 8 MiB undrawn budget.
    const seedRace = await mountAvatar(raceProc, 'bot-race', 'upload:v1', hostKey)
    const waitV2 = await mountAvatar(raceProc, 'bot-race', 'upload:v2', hostKey)
    seedRace.unmount()
    waitV2.unmount()
    const evClient = createFakeRpcClient()
    raceProc.noteListedBots(evClient, 'evict-host', [
      { id: 'ev1', avatar: 'upload:1' },
      { id: 'ev2', avatar: 'upload:2' }
    ])
    for (const [i, id] of ['ev1', 'ev2'].entries()) {
      const evView = await mountAvatar(raceProc, id, `upload:${i + 1}`, 'evict-host')
      evClient.requests[i]?.resolve({ id, ok: true, result: { png: PNG } })
      await raceProc.act(async () => {})
      evView.unmount()
    }
    await raceProc.act(async () => {})
    const slowDisk = deferred<void>()
    fake.pauseRead(slowDisk)
    const raceView = await mountAvatar(raceProc, 'bot-race', 'upload:v1', hostKey)
    raceProc.noteListedBots(raceClient, hostKey, [{ id: 'bot-race', avatar: 'upload:v2' }])
    await raceProc.act(async () => {})
    raceClient.requests[0]?.resolve({
      id: 'race-v2',
      ok: true,
      result: { png: 'VjI=', avatar: 'upload:v2' }
    })
    await raceProc.act(async () => {})
    expect(raceView.shown()).toBe('data:image/png;base64,VjI=')
    slowDisk.resolve()
    await raceProc.act(async () => {})
    expect(raceView.shown()).toBe('data:image/png;base64,VjI=')
    raceView.unmount()

    // RPC reply supersedes an in-flight v1 disk hydrate even if a second budget eviction drops v2 before the read lands.
    await fetchIntoStore(hostKey, 'bot-superseded', 'upload:v1', 'VjE=')
    const supProc = await freshProcess()
    const supSeed = await mountAvatar(supProc, 'bot-superseded', 'upload:v1', hostKey)
    const supWait = await mountAvatar(supProc, 'bot-superseded', 'upload:v2', hostKey)
    supSeed.unmount()
    supWait.unmount()
    const ev2Client = createFakeRpcClient()
    supProc.noteListedBots(ev2Client, 'sup-evict', [
      { id: 's1', avatar: 'upload:1' },
      { id: 's2', avatar: 'upload:2' },
      { id: 's3', avatar: 'upload:3' },
      { id: 's4', avatar: 'upload:4' }
    ])
    for (const [i, id] of ['s1', 's2'].entries()) {
      const v = await mountAvatar(supProc, id, `upload:${i + 1}`, 'sup-evict')
      ev2Client.requests[i]?.resolve({ id, ok: true, result: { png: PNG } })
      await supProc.act(async () => {})
      v.unmount()
    }
    await supProc.act(async () => {})
    const staleRead = deferred<void>()
    fake.pauseRead(staleRead)
    const supView1 = await mountAvatar(supProc, 'bot-superseded', 'upload:v1', hostKey)
    const supClient = createFakeRpcClient()
    supProc.noteListedBots(supClient, hostKey, [{ id: 'bot-superseded', avatar: 'upload:v2' }])
    await supProc.act(async () => {})
    supClient.requests[0]?.resolve({
      id: 'sup-v2',
      ok: true,
      result: { png: 'VjI=', avatar: 'upload:v2' }
    })
    await supProc.act(async () => {})
    expect(supView1.shown()).toBe('data:image/png;base64,VjI=')
    supView1.unmount()
    // Second eviction drops v2 while staleRead is still paused; remounting v1 must never paint stale v1.
    for (const [i, id] of ['s3', 's4'].entries()) {
      const v = await mountAvatar(supProc, id, `upload:${i + 3}`, 'sup-evict')
      ev2Client.requests[i + 2]?.resolve({ id, ok: true, result: { png: PNG } })
      await supProc.act(async () => {})
      v.unmount()
    }
    await supProc.act(async () => {})
    const supView2 = await mountAvatar(supProc, 'bot-superseded', 'upload:v1', hostKey)
    staleRead.resolve()
    await supProc.act(async () => {})
    expect(supView2.shown()).toBeNull()
    supClient.requests[1]?.resolve({
      id: 'sup-v2-again',
      ok: true,
      result: { png: 'VjI=', avatar: 'upload:v2' }
    })
    await supProc.act(async () => {})
    expect(supView2.shown()).toBe('data:image/png;base64,VjI=')
    supView2.unmount()

    // Invalidation while an earlier v1 write is still pending must queue a delete so stale v1 never survives on disk.
    const pendProc = await freshProcess()
    const pendClient = createFakeRpcClient()
    const writeGate = deferred<void>()
    fake.pauseWrite(writeGate)
    pendProc.noteListedBots(pendClient, hostKey, [{ id: 'bot-pend', avatar: 'upload:v1' }])
    const p1 = await mountAvatar(pendProc, 'bot-pend', 'upload:v1', hostKey)
    pendClient.requests[0]?.resolve({
      id: 'p1',
      ok: true,
      result: { png: 'VjE=', avatar: 'upload:v1' }
    })
    await pendProc.act(async () => {})
    const p2 = await mountAvatar(pendProc, 'bot-pend', 'upload:v2', hostKey)
    pendClient.requests[1]?.resolve({
      id: 'p2',
      ok: true,
      result: { png: null, avatar: null }
    })
    await pendProc.act(async () => {})
    writeGate.resolve()
    await pendProc.act(async () => {})
    p1.unmount()
    p2.unmount()
    expect(await readCold(hostKey, 'bot-pend', 'upload:v1')).toBeNull()

    // An in-flight v2 RPC evicted by budget pass must still update a freshly disk-hydrated v1 record on reply.
    await fetchIntoStore(hostKey, 'bot-evict-rpc', 'upload:v1', 'VjE=')
    const evProc = await freshProcess()
    const fillClient = createFakeRpcClient()
    evProc.noteListedBots(fillClient, 'fill-host', [
      { id: 'f1', avatar: 'upload:1' },
      { id: 'f2', avatar: 'upload:2' }
    ])
    const fillViews = []
    for (const [i, id] of ['f1', 'f2'].entries()) {
      const view = await mountAvatar(evProc, id, `upload:${i + 1}`, 'fill-host')
      fillClient.requests[i]?.resolve({ id, ok: true, result: { png: PNG } })
      await evProc.act(async () => {})
      fillViews.push(view)
    }
    const botClient = createFakeRpcClient()
    evProc.noteListedBots(botClient, hostKey, [{ id: 'bot-evict-rpc', avatar: 'upload:v2' }])
    const initV1 = await mountAvatar(evProc, 'bot-evict-rpc', 'upload:v1', hostKey)
    const initV2 = await mountAvatar(evProc, 'bot-evict-rpc', 'upload:v2', hostKey)
    initV1.unmount()
    initV2.unmount()
    // Unmounting f1 then f2 leaves bot-evict-rpc oldest undrawn, so budget trim evicts it while v2 RPC is out.
    fillViews.forEach((view) => view.unmount())
    await evProc.act(async () => {})
    const remounted = await mountAvatar(evProc, 'bot-evict-rpc', 'upload:v1', hostKey)
    expect(remounted.shown()).toBe('data:image/png;base64,VjE=')
    botClient.requests[0]?.resolve({
      id: 'evict-v2',
      ok: true,
      result: { png: 'VjI=', avatar: 'upload:v2' }
    })
    await evProc.act(async () => {})
    expect(remounted.shown()).toBe('data:image/png;base64,VjI=')
    remounted.unmount()
  })

  it('fences late disk reads, RPC replies, and writes across host unpair and revocation', async () => {
    const fake = createFakeSealedStore()
    activeStore = async () => fake.store
    const pairedHostId = 'paired-fenced'
    const hostKey = `${pairedHostId}\nlocal`
    const botId = 'bot-fenced'
    await fetchIntoStore(hostKey, botId, 'upload:v1', 'U0VFRA==')

    // Late disk read after unpair must not repopulate memory.
    const readProc = await freshProcess()
    const readGate = deferred<void>()
    fake.pauseRead(readGate)
    const readView = await mountAvatar(readProc, botId, 'upload:v1', hostKey)
    readProc.forgetBotAvatarClients(pairedHostId)
    readGate.resolve()
    await readProc.act(async () => {})
    expect(readView.shown()).toBeNull()
    readView.unmount()

    // Late RPC reply after unpair + wipe must neither display nor write back.
    fake.wipeHost(pairedHostId)
    const rpcProc = await freshProcess()
    const cRpc = createFakeRpcClient()
    rpcProc.noteListedBots(cRpc, hostKey, [{ id: botId, avatar: 'upload:v2' }])
    const rpcView = await mountAvatar(rpcProc, botId, 'upload:v2', hostKey)
    rpcProc.forgetBotAvatarClients(pairedHostId)
    fake.wipeHost(pairedHostId)
    cRpc.requests[0]?.resolve({
      id: 'late',
      ok: true,
      result: { png: 'TEFURQ==', avatar: 'upload:v2' }
    })
    await rpcProc.act(async () => {})
    expect(rpcView.shown()).toBeNull()
    rpcView.unmount()
    expect(await readCold(hostKey, botId, 'upload:v2')).toBeNull()

    // Revocation clears memory and blocks a pending write; re-acceptance restarts mounted avatars without remount.
    const revProc = await freshProcess()
    const cRev = createFakeRpcClient()
    revProc.noteListedBots(cRev, hostKey, [{ id: botId, avatar: 'upload:v3' }])
    const revView = await mountAvatar(revProc, botId, 'upload:v3', hostKey)
    const openGate = deferred<KeptServerBotStore | null>()
    activeStore = () => openGate.promise
    cRev.requests[0]?.resolve({ id: 'rev', ok: true, result: { png: 'UkVW', avatar: 'upload:v3' } })
    await revProc.act(async () => {})
    expect(revView.shown()).toBe('data:image/png;base64,UkVW')

    revProc.act(() => revProc.setBotAvatarRevoked(pairedHostId, true))
    await revProc.act(async () => {})
    expect(revView.shown()).toBeNull()
    openGate.resolve(fake.store)
    await revProc.act(async () => {})

    activeStore = async () => fake.store
    expect(await readCold(hostKey, botId, 'upload:v3')).toBeNull()

    // Accepting the host again restarts the still-mounted avatar without needing a remount.
    revProc.act(() => revProc.setBotAvatarRevoked(pairedHostId, false))
    await revProc.act(async () => {})
    cRev.requests[1]?.resolve({
      id: 'reaccept',
      ok: true,
      result: { png: 'UkVBQ0M=', avatar: 'upload:v3' }
    })
    await revProc.act(async () => {})
    expect(revView.shown()).toBe('data:image/png;base64,UkVBQ0M=')
    revView.unmount()
  })

  it('isolates hosts sharing a bot id on disk and degrades cleanly on corrupt, oversized, or unavailable entries', async () => {
    const fake = createFakeSealedStore()
    activeStore = async () => fake.store
    const botId = 'shared-bot'
    const pairs = [
      ['paired-a\nlocal', 'QUFB'],
      ['paired-b\nlocal', 'QkJC'],
      ['paired-a\nserver-1', 'UkVS']
    ] as const
    for (const [key, png] of pairs) {
      await fetchIntoStore(key, botId, 'upload:v1', png)
    }

    const readAll = async () => {
      const out: (string | null)[] = []
      for (const [key] of pairs) {
        out.push(await readCold(key, botId, 'upload:v1'))
      }
      return out
    }
    expect(await readAll()).toEqual([
      'data:image/png;base64,QUFB',
      'data:image/png;base64,QkJC',
      'data:image/png;base64,UkVS'
    ])
    fake.wipeHost('paired-a')
    expect(await readAll()).toEqual([null, 'data:image/png;base64,QkJC', null])

    // Corrupt entry repairs via RPC; oversized stays memory-only; unavailable store falls back to RPC.
    fake.seedRaw('paired-b', 'bots.avatar.v1|paired-b\nlocal\0bot-corrupt', 'corrupt-entry')
    expect(await fetchIntoStore('paired-b\nlocal', 'bot-corrupt', 'upload:v1', 'RklY')).toBe(
      'data:image/png;base64,RklY'
    )
    const hugePng = 'B'.repeat(DEVICE_STORE_MAX_VALUE_LENGTH + 1)
    expect(await fetchIntoStore('paired-b\nlocal', 'bot-big', 'upload:big', hugePng)).toBe(
      `data:image/png;base64,${hugePng}`
    )
    expect(await readCold('paired-b\nlocal', 'bot-big', 'upload:big')).toBeNull()

    fake.throwOnAccess = true
    expect(await fetchIntoStore('paired-b\nlocal', 'bot-err', 'upload:v1', 'T0s=')).toBe(
      'data:image/png;base64,T0s='
    )
  })
})
