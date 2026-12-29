import type * as RelayFeed from '../../worktree/execution-hosts/relay-hosts-feed'
import * as homes from '../../../../src/shared/bots/workspaces/bot-homes'
import * as catalog from '../core/host-bot-store'
import * as purposes from '../create/use-bot-purposes'
import * as updates from '../../host-screen/identity/updates/keyed-update-listeners'
import { triage } from './task-bot.test-fixture'
import * as query from '@tanstack/react-query'
import type { SendTaskTarget } from './send-task-target'
import { createElement, type ReactElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { useSendTaskToBot } from './use-send-task-to-bot'
import { useTaskBotHosts } from './use-task-bot-hosts'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import * as counts from '../../../../src/shared/testing/operation-count.test-support'
import * as rpc from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { PhoneBot } from '../core/host-bots-operations'
import { readHostBots } from '../core/host-bots-read'
import { readTaskBotsOnce } from './task-bot-hosts'
const { forgetHostBots, publishHostBots, queuedTaskBotReads } = catalog
afterEach(() => vi.restoreAllMocks())
const nav = { addListener: () => () => {}, isFocused: () => true }
vi.mock('expo-router', () => ({ useNavigation: () => nav }))
vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  ScrollView: 'ScrollView',
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => true }) },
  Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios ?? spec.default }
}))
vi.mock('../../components/bottom-drawer/keyed-bottom-drawer', () => ({ KeyedBottomDrawer: 'D' }))
vi.mock('../../components/composer-input/MessageBox', () => ({ MessageBox: 'Input' }))
vi.mock('../../components/icons/TaskProviderLogo', () => ({ TaskProviderLogo: 'Logo' }))
vi.mock('../../components/list/ListGroup', () => ({
  ListGroup: 'Group',
  ListRow: 'Row',
  SectionHeader: 'Header'
}))
vi.mock('../../components/nav-bar/SheetHeader', () => ({ SheetHeader: 'Header' }))
vi.mock('../../components/sheets/SheetPrimaryButton', () => ({ SheetPrimaryButton: 'Button' }))
vi.mock('../../theme/themed-styles', () => ({
  themedStyleSheet: vi.fn(),
  useThemedStyles: () => (sheets++, {})
}))
vi.mock('../../i18n/use-mobile-translation', () => ({ useMobileTranslation: () => String }))
vi.mock('../avatars/MobileBotAvatar', () => ({ MobileBotAvatar: 'Avatar' }))
let sheets = 0
let projections = 0
vi.mock('../host-bot-row-facts', () => ({ mobileBotAvatarSource: () => projections++ }))
vi.mock('../../host-catalog/use-host-profile', () => ({ useHostProfile: () => null }))
vi.mock('../../host-descriptors/use-host-display', () => ({
  useHostDisplay: () => ({ title: 'Desk' })
}))
it('lists a computer once, then opens N and 10N more tasks without a request', async () => {
  const io = counts.countIo()
  onTestFinished(() => io.restore())
  for (const botsEnabled of [true, false]) {
    await counts.expectIoAtScale(
      async (size) => {
        const id = `desk-${botsEnabled}-${size}`
        const { client, lists, release, readLocal } = detail(0, id, { botsEnabled })
        await release()
        await readLocal()
        expect(lists).toHaveLength(1)
        io.spy('rpc', client, 'sendRequest')
        return readLocal
      },
      async (read, size) => {
        for (let i = 0; i < size; i++) {
          await read()
        }
      },
      { n: 2, ceiling: { fs: 0, rpc: 0, sql: 0 }, io }
    )
  }
})
// #84908: one empty reply used to copy every listing, and queued reads outlived the task.
const capabilities = [BOTS_MOBILE_RUNTIME_CAPABILITY, MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY]
const server = (i: number) => ({ hostId: `runtime:${i}`, label: String(i), relay: 'ready' })
let servers: { hostId: string; label: string; relay: string }[] = []
vi.mock('../../worktree/execution-hosts/relay-hosts-feed', async (load) => ({
  ...(await load<typeof RelayFeed>()),
  useRelayHosts: () => servers
}))
type Scenario = { holdLists?: boolean; unreadable?: string; botsEnabled?: boolean }
function detail(size: number, id: string, scenario: Scenario = {}, bots: unknown[] = []) {
  const { holdLists, unreadable, botsEnabled = true } = scenario
  onTestFinished(() => forgetHostBots(id))
  const cache = new query.QueryClient()
  const rosters: string[] = []
  const probes: string[] = []
  const lists: string[] = []
  const calls = { rosters, probes, lists }
  let picker: ReturnType<typeof useSendTaskToBot>
  let sheet: ReactElement<{ onClose(): void }> | null
  type Drawer = { sheet: SendTaskTarget | null; children(t: SendTaskTarget): typeof sheet }
  const listGate = holdLists ? Promise.withResolvers<void>() : null
  let result: ReturnType<typeof useTaskBotHosts>
  const source = { hostId: id, hostCapabilities: capabilities, connState: 'connected' as const }
  const issue = { title: 'Issue', task: { provider: 'github', number: 1, url: 'url' } } as const
  const options = { hostLabel: 'Desktop', active: true, presentHosts: true }
  let latest: ReactTestRenderer
  let refresh: (present?: boolean) => void
  servers = Array.from({ length: size }, (_, i) => server(i))
  let generation = 1
  const client = rpc.createFakeRpcClient({ getGeneration: () => generation })
  const gate = Promise.withResolvers<void>()
  let active = 0
  let peak = 0
  client.sendRequest = async (method, _, options) => {
    const server = options?.envelope?.executionHost
    const route = String(server ?? 'local')
    if (method === 'status.get') {
      calls.probes.push(route)
      active += Number(!!server)
      peak = Math.max(peak, active)
      await gate.promise
      active -= Number(!!server)
      return rpc.rpcSuccess('status', { capabilities })
    }
    if (method === 'bots.roster') {
      calls.rosters.push(route)
      return rpc.rpcSuccess('roster', { bots: [] })
    }
    calls.lists.push(route)
    if (unreadable && server === unreadable) {
      throw new Error('unreadable')
    }
    await listGate?.promise
    return rpc.rpcSuccess('list', { bots, botsEnabled, hideBotCreatedWorkspaces: false })
  }
  let renders = 0
  function Reader() {
    renders++
    result = useTaskBotHosts({ ...source, desktopClient: client }, options)
    return null
  }
  function project(itemType: string) {
    query.notifyManager.setScheduler(queueMicrotask)
    onTestFinished(() => query.notifyManager.setScheduler(query.defaultScheduler))
    const projectRowItem = { itemType, content: itemType === 'ISSUE' ? issue.task : {} }
    const model = { ...source, desktopClient: client, actionItem: null }
    const projectRow = { closeProjectRow: () => undefined, projectRowItem }
    return open(function Project() {
      renders++
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes only the model fields read by useSendTaskToBot.
      const [screen, row] = [model, projectRow] as unknown as Parameters<typeof useSendTaskToBot>
      picker = useSendTaskToBot(screen, row)
      const drawer: ReactElement<Drawer> = picker.drawer
      const { sheet: target, children } = drawer.props
      sheet = target && children(target)
      return createElement(query.QueryClientProvider, { client: cache }, sheet)
    })
  }
  function open(Component: () => ReactElement | null = Reader, present = true) {
    options.presentHosts = present
    act(() => void (latest = create(createElement(Component))))
    const tree = latest
    refresh = (present = options.presentHosts) => {
      options.presentHosts = present
      act(() => tree.update(createElement(Component)))
    }
    return () => void act(() => tree.unmount())
  }
  return {
    client,
    readLocal: () => readTaskBotsOnce({ hostId: 'local', hostKey: `${id}\nlocal`, client }, client),
    root: () => latest.root,
    open,
    project,
    cache,
    ...calls,
    show: () => act(async () => picker.open(issue)),
    async publishAll(name?: string) {
      for (const { hostId } of servers.toReversed()) {
        await act(async () => this.publish(hostId, name))
      }
    },
    async showLocal(length: number) {
      onTestFinished(project('ISSUE'))
      await this.release()
      const bots: PhoneBot[] = Array.from({ length }, (_, i) => ({ ...triage, id: String(i) }))
      act(() => publishHostBots(`${id}\nlocal`, { bots, hideBotCreated: false }))
      await this.show()
    },
    hide: () => act(() => sheet?.props.onClose()),
    publish: (host: string, name?: string, paused = false) =>
      publishHostBots(`${id}\n${host}`, {
        bots: name ? [{ ...triage, name, paused, avatarOutfit: 'tie' }] : [],
        hideBotCreated: false
      }),
    offered: () => result.offered,
    reconnect: () => generation++,
    renders: () => renders,
    sole: () => result.heading.getSoleReady(),
    first: () => result.heading.firstFor(`${id}\nruntime:0`),
    ids: () => result.hostKeys.map((k) => k.slice(id.length + 1)),
    relay(next: typeof servers) {
      servers = next
      return act(async () => refresh())
    },
    refresh: (present?: boolean) => refresh(present),
    finish: () => act(async () => listGate?.resolve()),
    peak: () => peak,
    release: () => act(async () => gate.resolve())
  }
}
const hostArray = (a: unknown) =>
  Array.isArray(a) && (!!a[0]?.hostKey || (typeof a[0] === 'string' && a[0].endsWith('\nlocal')))
function hostVisits(id: string) {
  const iterator = Object.getPrototypeOf(new Map().values())
  const next = iterator.next
  let visits = 0
  iterator.next = function () {
    const result = next.call(this)
    visits += Number(!!result.value?.hostKey?.startsWith(`${id}\n`))
    return result
  }
  onTestFinished(() => void (iterator.next = next))
  return () => visits
}
for (const size of [10, 100]) {
  it(`#84908 keeps local rows stable across ${size} picks`, async () => {
    const page = detail(4, `rows-${size}`, {}, [triage])
    await page.showLocal(size)
    const rows = page.root().findAllByProps({ accessibilityRole: 'radio' })
    const sort = vi.spyOn(homes, 'sortBotsBySidebarOrder')
    const map = vi.spyOn(Array.prototype, 'map')
    sheets = projections = 0
    for (let i = 0; i < size; i++) {
      const row = rows[i % 2 ? size - 1 : 0]
      act(() => row.props.onPress())
      expect(rows.filter((r) => r.props.selected)).toEqual([row])
    }
    expect([sort.mock.calls.length, projections, sheets]).toEqual([0, 0, 0])
    expect(map.mock.contexts.some(hostArray)).toBe(false)
  })
  it(`isolates picked refreshes and first heading changes at ${size}`, async () => {
    const id = `picked-${size}`
    const page = detail(size, id, {}, [triage])
    let changes = 0
    const listeners = updates.createKeyedUpdateListeners()
    const subscribe = listeners.subscribeKey
    listeners.subscribeKey = (key, callback) => {
      changes++
      const off = subscribe(key, callback)
      return () => (changes++, off())
    }
    vi.spyOn(updates, 'createKeyedUpdateListeners').mockReturnValueOnce(listeners)
    let churn = 0
    const subscribeBots = catalog.subscribeHostBots
    vi.spyOn(catalog, 'subscribeHostBots').mockImplementation((l, k) => {
      const off = subscribeBots(l, k)
      churn += Number(!k)
      return () => ((churn += Number(!k)), off())
    })
    onTestFinished(page.project('ISSUE'))
    await page.release()
    await page.show()
    const host = `runtime:${size - 1}` as const
    const client = scopeRpcClientToExecutionHost(page.client, host)
    const rows = () => page.root().findAllByProps({ accessibilityRole: 'radio' })
    expect(changes).toBeGreaterThan(0)
    const map = vi.spyOn(Array.prototype, 'map')
    const hooks = vi.spyOn(purposes, 'useBotPurposes')
    let reads = 0
    for (const { hostId } of servers.slice(1)) {
      const bot = catalog.readListedHostBots(`${id}\n${hostId}`)[0]
      Object.defineProperty(bot, 'paused', { get: () => (reads++, false), configurable: true })
    }
    for (const phase of ['relay', 'label']) {
      const sorts = vi.spyOn(Array.prototype, 'sort').mockClear()
      map.mockClear()
      hooks.mockClear()
      sheets = reads = churn = 0
      for (let i = 0; i < size; i++) {
        const label = phase === 'label' && i < size - 1 ? `Edit${i}` : '0'
        const offline = phase === 'relay' && i % 2 === 0
        const relay = offline ? 'connecting' : 'ready'
        await page.relay([{ ...server(0), label, relay }, ...servers.slice(1)])
        expect(rows()[1].props.disabled).toBe(offline)
        expect(page.root().findAllByProps({ title: label })).toHaveLength(1)
      }
      expect.soft([sheets, map.mock.contexts.filter(hostArray).length], phase).toEqual([0, 0])
      const routeIds = (a: unknown) => Array.isArray(a) && String(a[0]).startsWith('runtime:')
      expect.soft(sorts.mock.contexts.filter(routeIds).length, phase).toBe(0)
      const others = hooks.mock.calls.filter((c) => c[2] !== 'runtime:0')
      expect.soft([others.length, reads, churn], phase).toEqual([0, 0, 0])
    }
    for (const phase of ['auto', 'tap']) {
      const name = phase === 'tap' ? 'Bot' : undefined
      act(() => servers.slice(0, -1).forEach((s) => page.publish(s.hostId, name)))
      map.mockClear()
      sheets = 0
      for (let i = 0; i < size; i++) {
        const odd = !!(i % 2)
        if (phase === 'tap') {
          const row = rows().at(odd ? -1 : 0)!
          act(() => row.props.onPress())
          expect(row.props.selected).toBe(true)
        } else {
          act(() => page.publish('local', 'Bot', !odd))
          expect(page.root().findByProps({ label: 'bots.sendTask.send' }).props.disabled).toBe(odd)
        }
      }
      expect.soft([sheets, map.mock.contexts.filter(hostArray).length], phase).toEqual([0, 0])
    }
    expect(page.root().findAllByProps({ selected: true })).toHaveLength(1)
    for (const phase of ['equal', 'rename', 'empty', 'toggle']) {
      map.mockClear()
      changes = projections = sheets = 0
      for (let i = 0; i < size; i++) {
        await act(async () => {
          if (phase === 'equal') {
            const reply = await readHostBots(client, `${id}\n${host}`)
            expect(reply.kind).toBe('bots')
          } else if (phase === 'rename') {
            page.publish(host, `Bot ${i}`)
          } else if (phase === 'toggle') {
            page.publish('local', i % 2 ? undefined : 'Paused', true)
          } else {
            page.publish(i ? `runtime:${i - 1}` : 'local')
          }
        })
        if (phase === 'empty') {
          const headers = page.root().findAllByProps({ title: String(i) })
          expect(headers.map((h) => h.props.first)).toEqual(i === size - 1 ? [] : [true])
        }
      }
      const maps = map.mock.contexts.filter(hostArray).length
      expect.soft([sheets, maps, changes], phase).toEqual([0, 0, 0])
      const bodies = phase === 'equal' ? 0 : phase === 'toggle' ? size * 1.5 : size
      expect.soft(projections, phase).toBe(bodies)
    }
  })
  it.each(['DRAFT_ISSUE', 'REDACTED'])(`skips %s at ${size}`, async (type) => {
    const page = detail(size, `${type}${size}`)
    for (const row of [type, 'ISSUE']) {
      const close = page.project(row)
      await page.release()
      close()
      const calls = row === type ? 0 : size + 1
      expect.soft([page.probes.length, page.lists.length]).toEqual([calls, calls])
    }
  })
  it.each([false, true])(`#84908 projections at ${size}, open=%s`, async (open) => {
    const id = `sparse-${size}${open}`
    const page = detail(size, id)
    const close = page.open(undefined, open)
    const sort = vi.spyOn(Array.prototype, 'sort')
    const visits = hostVisits(id)
    onTestFinished(() => (close(), page.release()))
    if (!open) {
      const before = page.renders()
      for (const name of ['Bot', 'Renamed']) {
        await page.publishAll(name)
        expect.soft([page.renders() - before, visits(), page.offered()]).toEqual([1, 0, true])
      }
      expect(sort.mock.contexts.some(hostArray)).toBe(false)
      page.refresh(true)
      expect(page.first()).toBe(true)
      page.refresh(false)
      expect.soft(page.first()).toBe(true)
      const start = page.renders()
      await page.publishAll()
      expect([page.renders() - start, page.offered()]).toEqual([1, false])
      return
    }
    for (let i = 0; i < size; i++) {
      await act(async () => page.publish('runtime:0', String(i)))
      expect(page.sole()).toEqual({ hostKey: `${id}\nruntime:0`, botId: 'b1' })
    }
    page.refresh(false)
    expect.soft(page.sole()).toEqual({ hostKey: `${id}\nruntime:0`, botId: 'b1' })
    page.refresh(true)
    expect.soft(visits()).toBeLessThanOrEqual(size)
    const before = page.renders()
    const start = visits()
    await act(async () => {
      servers.toReversed().forEach(({ hostId }) => page.publish(hostId, hostId))
      page.publish('local', 'Desktop')
    })
    expect(visits() - start).toBeLessThanOrEqual(size + 1)
    expect(page.renders() - before).toBe(0)
    expect(page.ids()).toEqual(['local', ...servers.map((s) => s.hostId)])
    await act(async () => page.publish('local'))
    expect(page.first()).toBe(true)
    act(() => forgetHostBots(id))
    expect(page.offered()).toBe(false)
    act(() => page.publish('local', 'Bot', true))
    expect(page.offered()).toBe(false)
    servers = servers.map((s) => ({ ...s, relay: 'connecting' }))
    page.refresh()
    act(() => page.publish('runtime:0', 'Offline'))
    expect(page.offered()).toBe(false)
  })
  it(`drops abandoned waiters and admits no lists after close at ${size}`, async () => {
    const page = detail(size, `toggle-${size}`)
    Array.from({ length: 10 }, () => page.open()())
    expect.soft(queuedTaskBotReads.size).toBe(0)
    await page.release()
    expect.soft(page.lists).toHaveLength(0)
    onTestFinished(page.open())
    await page.release()
    expect(page.peak()).toBe(4)
    expect([new Set(page.lists).size, page.lists.length]).toEqual([size + 1, size + 1])
  })
  it(`bounds cold catalog copies and probes with a surviving reader at ${size}`, async () => {
    const id = `survive-${size}`
    const page = detail(size, id)
    const close = page.open()
    onTestFinished(page.open())
    close()
    const set = Map.prototype.set
    let copies = 0
    Map.prototype.set = function (key, value) {
      const remote = typeof key === 'string' && key.startsWith(`${id}\nruntime:`)
      copies += Number(remote && Array.isArray(value))
      return set.call(this, key, value)
    }
    onTestFinished(() => void (Map.prototype.set = set))
    onTestFinished(() => forgetHostBots('other'))
    await page.release()
    expect.soft(page.peak()).toBeLessThanOrEqual(4)
    expect([new Set(page.lists).size, page.lists.length]).toEqual([size + 1, size + 1])
    expect.soft(copies).toBeLessThanOrEqual(size)
    copies = 0
    act(() => publishHostBots('other\nlocal', { bots: [], hideBotCreated: false }))
    expect.soft(copies).toBe(0)
  })
  it(`forgets unsupported epochs even when re-pairing the same ${size} routes`, async () => {
    for (let i = 0; i < size; i++) {
      const id = `forget-${i}`
      const client = rpc.createFakeRpcClient()
      const status = rpc.rpcSuccess('status', { capabilities: [] })
      const probes = vi.spyOn(client, 'sendRequest').mockResolvedValue(status)
      const hostId = 'runtime:one' as const
      const scoped = scopeRpcClientToExecutionHost(client, hostId)
      const host = { hostId, hostKey: `${id}\n${hostId}`, client: scoped }
      await readTaskBotsOnce(host, client)
      await readTaskBotsOnce(host, client)
      expect(probes.mock.calls.length).toBe(1)
      forgetHostBots(id)
      await readTaskBotsOnce(host, client)
      expect(probes.mock.calls.length).toBe(2)
      forgetHostBots(id)
    }
  })
}
it('retries an unreadable listing on the next open', async () => {
  const page = detail(0, 'retry')
  await page.release()
  vi.spyOn(page.client, 'sendRequest').mockRejectedValueOnce(new Error('disconnected'))
  await page.readLocal()
  await page.readLocal()
  expect(page.lists).toEqual(['local'])
})
it('fences late replies and queued probes when the pairing is replaced', async () => {
  const old = detail(10, 'replace')
  onTestFinished(old.open())
  forgetHostBots('replace')
  const current = detail(10, 'replace')
  onTestFinished(current.open())
  await old.release()
  await current.release()
  expect(old.lists).toEqual([])
  expect(current.lists).toHaveLength(11)
})
it('keeps surviving reads when a server joins and leaves during a list', async () => {
  const page = detail(1, 'join', { holdLists: true })
  onTestFinished(page.open())
  await page.release()
  await page.relay([server(0), server(1)])
  await page.relay([server(0)])
  await page.finish()
  const expected = ['local', 'runtime:0', 'runtime:1']
  expect([page.probes.sort(), page.lists.sort()]).toEqual([expected, expected])
})
it('retries an unreadable server on reopen but skips unrelated row changes', async () => {
  const page = detail(2, 'retry-server', { unreadable: 'runtime:0' })
  const calls = () =>
    [page.probes, page.lists].map((rows) => rows.filter((id) => id === 'runtime:0').length)
  const close = page.open()
  await page.release()
  expect(calls()).toEqual([1, 1])
  await page.relay([server(0), { ...server(1), label: 'Updated' }])
  expect.soft(calls()).toEqual([1, 1])
  await page.relay([...servers, server(2)])
  expect.soft(calls()).toEqual([1, 1])
  close()
  const leave = page.open()
  await page.release()
  expect(calls()).toEqual([2, 2])
  page.reconnect()
  await act(async () => page.refresh())
  leave()
  expect(calls()).toEqual([3, 3])
})
it.each([1, 10, 100])('isolates updates and skips offline rosters at %i', async (size) => {
  const id = `equal-${size}`
  const page = detail(size, id)
  const visits = hostVisits(id)
  await page.showLocal(size === 1 ? 100 : 1)
  const methods = ['sort', 'flatMap', 'slice', 'map'] as const
  const spies = methods.map((k) => vi.spyOn(Array.prototype, k))
  for (const name of ['Bot', 'Edited']) {
    const renders = page.renders()
    const start = visits()
    projections = 0
    await page.publishAll(name)
    expect.soft(page.renders() - renders).toBe(0)
    expect.soft(visits() - start).toBeLessThanOrEqual(size)
    if (name === 'Bot') {
      expect.soft(projections).toBeLessThanOrEqual(2 * size + (size === 1 ? 100 : 5))
    } else {
      expect.soft(projections).toBe(size)
    }
  }
  const before = page.renders()
  projections = 0
  await page.publishAll('Edited')
  publishHostBots('elsewhere\nlocal', { bots: [], hideBotCreated: false })
  act(() => forgetHostBots('elsewhere'))
  expect([page.renders(), projections]).toEqual([before, 0])
  spies.forEach((spy) => expect.soft(spy.mock.contexts.some(hostArray)).toBe(false))
  expect(page.rosters).toHaveLength(size + 1)
  page.hide()
  servers = servers.map((s) => ({ ...s, relay: 'connecting' }))
  page.refresh()
  page.cache.clear()
  page.rosters.length = 0
  await page.show()
  expect(page.rosters).toEqual(['local'])
})
