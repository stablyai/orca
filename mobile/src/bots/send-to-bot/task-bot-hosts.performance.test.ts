// Guards the class of #69639 for phone Tasks: opening one task after another must not list each
// computer's bots again.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { forgetHostBots, publishHostBots, queuedTaskBotReads } from '../core/host-bot-store'
import { useSendTaskToBot } from './use-send-task-to-bot'
import { useTaskBotHosts } from './use-task-bot-hosts'
import { expect, it, vi } from 'vitest'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import {
  countIo,
  expectIoAtScale
} from '../../../../src/shared/testing/operation-count.test-support'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { PhoneBot } from '../core/host-bots-operations'
import { readTaskBotsOnce } from './task-bot-hosts'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => true }) },
  Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios ?? spec.default }
}))

vi.mock('../../components/bottom-drawer/keyed-bottom-drawer', () => ({
  KeyedBottomDrawer: 'Drawer'
}))
vi.mock('./SendTaskToBotSheet', () => ({ SendTaskToBotSheet: 'Sheet' }))
vi.mock('../../host-catalog/use-host-profile', () => ({ useHostProfile: () => null }))
vi.mock('../../host-descriptors/use-host-display', () => ({
  useHostDisplay: () => ({ title: 'Desk' })
}))

function computerWithoutBots(hostKey: string, botsEnabled: boolean) {
  const client = createFakeRpcClient()
  const methods: string[] = []
  client.sendRequest = async (method) => {
    methods.push(method)
    return rpcSuccess(
      '1',
      method === 'status.get'
        ? { capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY] }
        : { bots: [], botsEnabled, hideBotCreatedWorkspaces: false }
    )
  }
  return { client, hostKey, methods }
}

it('lists a computer once, then opens N and 10N more tasks without a request', async () => {
  const io = countIo()
  try {
    for (const botsEnabled of [true, false]) {
      await expectIoAtScale(
        async (size) => {
          const computer = computerWithoutBots(`desk-${botsEnabled}-${size}\nlocal`, botsEnabled)
          const { client, hostKey } = computer
          await readTaskBotsOnce({ hostId: 'local', hostKey, client }, client)
          expect(computer.methods.filter((method) => method === 'bots.list')).toHaveLength(1)
          io.spy('rpc', client, 'sendRequest')
          return computer
        },
        async ({ client, hostKey }, size) => {
          for (let opened = 0; opened < size; opened += 1) {
            await readTaskBotsOnce({ hostId: 'local', hostKey, client }, client)
          }
        },
        { n: 2, ceiling: { fs: 0, rpc: 0, sql: 0 }, io }
      )
    }
  } finally {
    io.restore()
  }
})

// #84908: one empty reply used to copy every listing, and queued reads outlived the task.
const capabilities = [BOTS_MOBILE_RUNTIME_CAPABILITY, MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY]
let servers: { hostId: string; label: string; relay: string }[] = []
vi.mock('../../worktree/execution-hosts/relay-hosts-feed', async (load) => ({
  ...(await load<typeof import('../../worktree/execution-hosts/relay-hosts-feed')>()),
  useRelayHosts: () => servers
}))

function detail(size: number, pairedHostId: string, holdLists = false, unreadable?: string) {
  const listGate = Promise.withResolvers<void>()
  const probes: string[] = []
  let result: ReturnType<typeof useTaskBotHosts>
  const source = {
    hostId: pairedHostId,
    hostCapabilities: capabilities,
    connState: 'connected' as const
  }
  const options = { hostLabel: 'Desktop', active: true, presentHosts: true }
  let refresh: () => void
  servers = Array.from({ length: size }, (_, i) => ({
    hostId: `runtime:${i}`,
    label: String(i),
    relay: 'ready'
  }))
  let generation = 1
  const client = createFakeRpcClient({ getGeneration: () => generation })
  const gate = Promise.withResolvers<void>()
  let active = 0
  let peak = 0
  const lists: string[] = []
  client.sendRequest = async (method, _, options) => {
    const server = options?.envelope?.executionHost
    if (method === 'status.get') {
      probes.push(String(server ?? 'local'))
      if (server) {
        peak = Math.max(peak, ++active)
      }
      await gate.promise
      if (server) {
        active--
      }
      return rpcSuccess('status', { capabilities })
    }
    lists.push(typeof server === 'string' ? server : 'local')
    if (unreadable && server === unreadable) {
      throw new Error('unreadable')
    }
    if (holdLists) {
      await listGate.promise
    }
    return rpcSuccess('list', { bots: [], botsEnabled: true, hideBotCreatedWorkspaces: false })
  }
  let renders = 0
  function Reader() {
    renders++
    result = useTaskBotHosts({ ...source, desktopClient: client }, options)
    return null
  }
  function project(itemType: string) {
    const content = itemType === 'ISSUE' ? { number: 1, url: 'url' } : { number: null, url: null }
    const projectRowItem = { itemType, content }
    const model = { ...source, desktopClient: client, actionItem: null, projectRowItem }
    return open(function Project() {
      useSendTaskToBot(model as unknown as Parameters<typeof useSendTaskToBot>[0])
      return null
    })
  }
  function open(Component = Reader) {
    let tree!: ReactTestRenderer
    act(() => {
      tree = create(createElement(Component))
    })
    refresh = () => act(() => tree.update(createElement(Component)))
    return () => act(() => tree.unmount())
  }
  return {
    open,
    project,
    options,
    offered: () => result.offered,
    lists,
    probes,
    reconnect: () => generation++,
    renders: () => renders,
    hosts: () => result.hosts,
    refresh: () => refresh(),
    finish: () => act(async () => listGate.resolve()),
    peak: () => peak,
    release: () => act(async () => gate.resolve())
  }
}

for (const size of [10, 100]) {
  it(`#84908 skips discovery for unsendable project rows at ${size}`, async () => {
    for (const type of ['DRAFT_ISSUE', 'REDACTED']) {
      const id = type + size
      const page = detail(size, id)
      for (const row of [type, 'ISSUE']) {
        const close = page.project(row)
        await page.release()
        close()
        const calls = row === type ? 0 : size + 1
        expect.soft([page.probes.length, page.lists.length]).toEqual([calls, calls])
      }
      forgetHostBots(id)
    }
  })

  it(`skips equal populated replies and unrelated forgets at ${size}`, async () => {
    const id = 'equal-' + size
    const page = detail(size, id)
    const close = page.open()
    await page.release()
    const publish = (host: string, name = 'Bot') =>
      publishHostBots(id + '\n' + host, {
        bots: [{ id: 'bot', name, avatarOutfit: 'tie' } as PhoneBot],
        hideBotCreated: false
      })
    await act(async () => servers.forEach(({ hostId }) => publish(hostId)))
    const before = page.renders()
    const sort = vi.spyOn(Array.prototype, 'sort')
    const sorts = () =>
      sort.mock.contexts.filter(
        (rows) => Array.isArray(rows) && rows[0]?.hostKey?.startsWith(id + '\n')
      ).length
    try {
      for (const { hostId } of servers) {
        await act(async () => publish(hostId))
      }
      expect.soft([page.renders() - before, sorts()]).toEqual([0, 0])
      publishHostBots('elsewhere\nlocal', { bots: [], hideBotCreated: false })
      act(() => forgetHostBots('elsewhere'))
      expect.soft([page.renders() - before, sorts()]).toEqual([0, 0])
      await act(async () => publish('runtime:0', 'Edited'))
      expect(page.hosts()[0]?.bots[0]?.name).toBe('Edited')
      expect(page.renders() - before).toBe(1)
    } finally {
      sort.mockRestore()
      close()
      forgetHostBots(id)
    }
  })

  it.each([false, true])(`#84908 projections at ${size}, open=%s`, async (open) => {
    const id = 'sparse-' + size + open
    const page = detail(size, id)
    page.options.presentHosts = open
    const close = page.open()
    const publish = (host: string, name?: string) =>
      publishHostBots(id + '\n' + host, {
        bots: name ? [{ name } as PhoneBot] : [],
        hideBotCreated: false
      })
    const sort = vi.spyOn(Array.prototype, 'sort')
    const iterator = Object.getPrototypeOf(new Map().values())
    const next = iterator.next
    let visits = 0
    iterator.next = function () {
      const result = next.call(this)
      if (result.value?.hostKey?.startsWith(id + '\n')) {
        visits++
      }
      return result
    }
    try {
      if (!open) {
        const before = page.renders()
        for (const name of ['Bot', 'Renamed']) {
          for (const { hostId } of servers.toReversed()) {
            await act(async () => publish(hostId, name))
          }
          expect.soft([page.renders() - before, visits, page.offered()]).toEqual([1, 0, true])
        }
        expect(sort.mock.contexts.some((a) => Array.isArray(a) && a[0]?.hostKey)).toBe(false)
        page.options.presentHosts = true
        page.refresh()
        expect(page.hosts().map((h) => h.hostId)).toEqual(servers.map((s) => s.hostId))
        page.options.presentHosts = false
        page.refresh()
        const start = page.renders()
        for (const { hostId } of servers) {
          await act(async () => publish(hostId))
        }
        expect([page.renders() - start, page.offered()]).toEqual([1, false])
        return
      }
      for (let i = 0; i < size; i++) {
        await act(async () => publish('runtime:0', String(i)))
        expect(page.hosts()[0]?.bots[0]?.name).toBe(String(i))
      }
      expect.soft(visits).toBeLessThanOrEqual(size)
      visits = 0
      await act(async () => {
        for (const { hostId } of servers.toReversed()) {
          publish(hostId, hostId)
        }
        publish('local', 'Desktop')
      })
      expect(visits).toBe(size + 1)
      expect(page.hosts().map((h) => h.hostId)).toEqual(['local', ...servers.map((s) => s.hostId)])
      await act(async () => publish('runtime:0'))
      expect(page.hosts().map((h) => h.hostId)).toEqual([
        'local',
        ...servers.slice(1).map((s) => s.hostId)
      ])
      act(() => forgetHostBots(id))
      expect(page.hosts()).toEqual([])
    } finally {
      sort.mockRestore()
      iterator.next = next
      close()
      await page.release()
      forgetHostBots(id)
    }
  })

  it(`drops every abandoned waiter behind four held probes at ${size}`, async () => {
    const id = 'toggle-' + size
    const page = detail(size, id)
    for (let i = 0; i < 10; i++) {
      page.open()()
    }
    expect.soft(queuedTaskBotReads.size).toBe(0)
    const close = page.open()
    await page.release()
    close()
    expect(page.peak()).toBe(4)
    expect(new Set(page.lists).size).toBe(size + 1)
    expect(page.lists).toHaveLength(size + 1)
    forgetHostBots(id)
  })

  it(`bounds cold catalog copies and probes with a surviving reader at ${size}`, async () => {
    const id = 'survive-' + size
    const page = detail(size, id)
    const close = page.open()
    const leave = page.open()
    close()
    const set = Map.prototype.set
    let copies = 0
    Map.prototype.set = function (key, value) {
      if (typeof key === 'string' && key.startsWith(id + '\nruntime:') && Array.isArray(value)) {
        copies++
      }
      return set.call(this, key, value)
    }
    try {
      await page.release()
      expect.soft(page.peak()).toBeLessThanOrEqual(4)
      expect(page.lists).toHaveLength(size + 1)
      expect(new Set(page.lists).size).toBe(size + 1)
      expect.soft(copies).toBeLessThanOrEqual(size)
      copies = 0
      act(() => publishHostBots('other\nlocal', { bots: [], hideBotCreated: false }))
      expect.soft(copies).toBe(0)
    } finally {
      Map.prototype.set = set
      leave()
      forgetHostBots(id)
      forgetHostBots('other')
    }
  })

  it(`admits no lists after close and completes on reopen at ${size}`, async () => {
    const id = 'close-' + size
    const page = detail(size, id)
    page.open()()
    await page.release()
    expect.soft(page.lists).toHaveLength(0)
    page.lists.length = 0
    const close = page.open()
    await page.release()
    close()
    expect(page.lists).toHaveLength(size + 1)
    forgetHostBots(id)
  })

  it(`forgets unsupported epochs even when re-pairing the same ${size} routes`, async () => {
    let stale = 0
    for (let i = 0; i < size; i++) {
      const id = 'forget-' + i
      const client = createFakeRpcClient()
      let probes = 0
      client.sendRequest = async () => {
        probes++
        return rpcSuccess('status', { capabilities: [] })
      }
      const host = {
        hostId: 'runtime:one' as const,
        hostKey: id + '\nruntime:one',
        client: scopeRpcClientToExecutionHost(client, 'runtime:one')
      }
      await readTaskBotsOnce(host, client)
      await readTaskBotsOnce(host, client)
      expect(probes).toBe(1)
      forgetHostBots(id)
      await readTaskBotsOnce(host, client)
      if (probes === 1) {
        stale++
      }
      forgetHostBots(id)
    }
    expect(stale).toBe(0)
  })
}

it('retries an unreadable listing on the next open', async () => {
  const { client, hostKey, methods } = computerWithoutBots('retry\nlocal', true)
  const send = client.sendRequest
  client.sendRequest = async () => {
    throw new Error('disconnected')
  }
  const host = { hostId: 'local' as const, hostKey, client }
  await readTaskBotsOnce(host, client)
  client.sendRequest = send
  await readTaskBotsOnce(host, client)
  expect(methods).toContain('bots.list')
})

it('fences late replies and queued probes when the pairing is replaced', async () => {
  const old = detail(10, 'replace')
  const closeOld = old.open()
  forgetHostBots('replace')
  const current = detail(10, 'replace')
  const closeCurrent = current.open()
  await old.release()
  await current.release()
  closeOld()
  closeCurrent()
  expect(old.lists).toEqual([])
  expect(current.lists).toHaveLength(11)
  forgetHostBots('replace')
})

it('keeps surviving reads when a server joins and leaves during a list', async () => {
  const page = detail(1, 'join', true)
  const close = page.open()
  await page.release()
  const original = servers
  servers = [...original, { hostId: 'runtime:1', label: '1', relay: 'ready' }]
  await act(async () => page.refresh())
  servers = original
  await act(async () => page.refresh())
  await page.finish()
  close()
  forgetHostBots('join')
  for (const calls of [page.probes, page.lists]) {
    expect.soft(calls.sort()).toEqual(['local', 'runtime:0', 'runtime:1'])
  }
})

it('retries an unreadable server on reopen but skips unrelated row changes', async () => {
  const page = detail(2, 'retry-server', false, 'runtime:0')
  const calls = () =>
    [page.probes, page.lists].map((rows) => rows.filter((id) => id === 'runtime:0').length)
  const close = page.open()
  await page.release()
  expect(calls()).toEqual([1, 1])
  servers = servers.map((row) => (row.hostId === 'runtime:1' ? { ...row, label: 'Updated' } : row))
  await act(async () => page.refresh())
  expect.soft(calls()).toEqual([1, 1])
  servers = [...servers, { hostId: 'runtime:2', label: 'New', relay: 'ready' }]
  await act(async () => page.refresh())
  expect.soft(calls()).toEqual([1, 1])
  close()
  const leave = page.open()
  await page.release()
  expect(calls()).toEqual([2, 2])
  page.reconnect()
  await act(async () => page.refresh())
  leave()
  forgetHostBots('retry-server')
  expect(calls()).toEqual([3, 3])
})
