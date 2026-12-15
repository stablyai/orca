import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../src/shared/bots/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { Translate } from '../i18n/mobile-i18n'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  firstReadOutcomeKey,
  retainFirstReadOutcomes,
  startBotListingReads,
  withFirstReadOutcome,
  type HostBotFirstReadOutcome
} from './host-bot-first-reads'
import { shownHostBotListings, type HostBotListing, type ListedHostBots } from './host-bot-listing'
import type * as HostBotListingReadModule from './host-bot-listing-read'
import type { ListingTarget } from './host-bot-listing-read'
import { useHostBots, type HostBotsResult } from './use-host-bots'

const readHostBotListingMock = vi.hoisted(() => vi.fn())
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))
vi.mock('./host-bot-listing-read', async (orig) => ({
  ...(await orig<typeof HostBotListingReadModule>()),
  readHostBotListing: readHostBotListingMock
}))
vi.mock('./kept-server-bot-listings', () => ({
  readKeptServerBotListings: vi.fn(async () => []),
  keepServerBotListing: vi.fn()
}))
vi.mock('../i18n/use-mobile-translation', () => ({ useMobileTranslation: () => translate }))

const translate: Translate = (_key, fallback) => fallback
const SERVER_A: ExecutionHostId = 'runtime:alpha'
const SERVER_B: ExecutionHostId = 'runtime:beta'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub client only passed to mocked readHostBotListing
const stubClient = { sendRequest: vi.fn() } as unknown as RpcClient
const CAPABILITIES = [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY]

const target = (hostId: ExecutionHostId, installationId?: string): ListingTarget => ({
  hostId,
  hostLabel: hostId,
  client: stubClient,
  key: `pair-1:${hostId}`,
  relaysCreate: true,
  ...(installationId ? { installationId } : {})
})
const listed = (hostId: ExecutionHostId, installationId?: string): ListedHostBots => ({
  kind: 'listed',
  hostId,
  hostLabel: hostId,
  ...(installationId ? { installationId } : {}),
  bots: [],
  groups: [],
  hideBotCreated: false,
  view: DEFAULT_BOT_SIDEBAR_VIEW,
  workspaceLineage: {},
  worktreeLineage: {}
})
const relayHost = (
  hostId: `runtime:${string}`,
  label: string,
  extra: Partial<MobileRelayHost> = {}
): MobileRelayHost => ({
  hostId,
  label,
  health: 'available',
  relay: 'ready',
  installationId: `inst-${hostId}`,
  ...extra
})

let renderer: ReactTestRenderer | undefined
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.useRealTimers()
  readHostBotListingMock.mockReset()
})

describe('host bot first-read state machine invariants', () => {
  it('ignores late completions from a stopped reader and isolates replacement installations', async () => {
    let resolveLate!: (value: HostBotListing | null) => void
    const latePromise = new Promise<HostBotListing | null>((r) => {
      resolveLate = r
    })
    const updates: HostBotListing[][] = []
    const outcomes = new Map<string, HostBotFirstReadOutcome>()
    const reader = startBotListingReads({
      pairedHostId: 'pair-1',
      hosts: [target(LOCAL_EXECUTION_HOST_ID), target(SERVER_A, 'inst-1')],
      isAnswered: (k) => outcomes.get(k) === 'answered',
      setListings: (update) => updates.push([...update([])]),
      setGroupsUnread: () => {},
      onOutcome: (k, o) => void outcomes.set(k, o),
      readListing: (host) =>
        host.hostId === LOCAL_EXECUTION_HOST_ID
          ? Promise.resolve(listed(LOCAL_EXECUTION_HOST_ID))
          : latePromise
    })

    reader.read()
    await Promise.resolve()
    await Promise.resolve()
    const localKey = firstReadOutcomeKey('pair-1', LOCAL_EXECUTION_HOST_ID)
    const oldKey = firstReadOutcomeKey('pair-1', SERVER_A, 'inst-1')
    const newKey = firstReadOutcomeKey('pair-1', SERVER_A, 'inst-2')
    expect(outcomes.get(localKey)).toBe('answered')

    reader.stop()
    resolveLate(listed(SERVER_A, 'inst-1'))
    await Promise.resolve()
    await Promise.resolve()
    expect(outcomes.has(oldKey)).toBe(false)
    expect(updates).toHaveLength(1)

    const retained = retainFirstReadOutcomes(
      withFirstReadOutcome(outcomes, oldKey, 'answered'),
      new Set([localKey, newKey])
    )
    expect([retained.get(localKey), retained.has(oldKey), retained.has(newKey)]).toEqual([
      'answered',
      false,
      false
    ])

    const replaced = relayHost(SERVER_A, 'New Alpha', {
      installationId: 'inst-2',
      health: 'connecting',
      relay: 'unavailable'
    })
    expect(
      shownHostBotListings([listed(SERVER_A, 'inst-1')], [replaced], translate, {
        confirmedServerHosts: [replaced],
        hydratedServerIds: new Set([SERVER_A])
      })
    ).toEqual([
      { kind: 'unreachable', hostId: SERVER_A, hostLabel: 'New Alpha', reason: 'waiting' }
    ])
  })

  it('bounds retries, clears pending on exhaustion, and skips retries on update-needed or answered refreshes', async () => {
    vi.useFakeTimers()
    const serverKey = firstReadOutcomeKey('pair-1', SERVER_A, 'inst-a')
    const runRead = async (
      readListing: () => Promise<HostBotListing | null>,
      initial: ReadonlyMap<string, HostBotFirstReadOutcome> = new Map()
    ) => {
      const recorded: HostBotFirstReadOutcome[] = []
      let outcomes = initial
      let attempts = 0
      const reader = startBotListingReads({
        pairedHostId: 'pair-1',
        hosts: [target(SERVER_A, 'inst-a')],
        isAnswered: (k) => outcomes.get(k) === 'answered',
        setListings: () => {},
        setGroupsUnread: () => {},
        onOutcome: (k, o) => {
          recorded.push(o)
          outcomes = withFirstReadOutcome(outcomes, k, o)
        },
        readListing: () => ((attempts += 1), readListing())
      })
      reader.read()
      await vi.runAllTimersAsync()
      reader.stop()
      return { attempts, outcomes, recorded }
    }

    let calls = 0
    const exhausted = await runRead(async () => {
      calls += 1
      if (calls === 1) {
        throw new Error('timeout')
      }
      return null
    })
    expect(exhausted.attempts).toBe(6)
    expect(exhausted.recorded).toEqual([
      'retrying',
      'retrying',
      'retrying',
      'retrying',
      'retrying',
      'failed'
    ])
    expect(exhausted.outcomes.get(serverKey)).toBe('failed')

    const update = await runRead(async () => ({
      kind: 'update-needed',
      hostId: SERVER_A,
      hostLabel: 'Alpha',
      installationId: 'inst-a'
    }))
    expect([update.attempts, update.outcomes.get(serverKey)]).toEqual([1, 'answered'])

    const refresh = await runRead(async () => null, new Map([[serverKey, 'answered']]))
    expect([refresh.attempts, refresh.outcomes.get(serverKey)]).toEqual([1, 'answered'])
  })

  it('skips unconfirmed servers on failed discovery and retries failed and retrying targets on pull-to-refresh', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const failHosts = new Set<ExecutionHostId>([SERVER_A, SERVER_B])
    const calls = new Map<ExecutionHostId, number>()
    readHostBotListingMock.mockImplementation(async (host: ListingTarget) => {
      calls.set(host.hostId, (calls.get(host.hostId) ?? 0) + 1)
      return host.hostId === LOCAL_EXECUTION_HOST_ID
        ? listed(LOCAL_EXECUTION_HOST_ID)
        : failHosts.has(host.hostId)
          ? null
          : listed(host.hostId, host.installationId)
    })

    const hostA = relayHost(SERVER_A, 'Alpha', { installationId: 'inst-a' })
    const hostB = relayHost(SERVER_B, 'Beta', { installationId: 'inst-b' })
    const onlyA = [hostA]
    const both = [hostA, hostB]
    let latest!: HostBotsResult
    const Probe = (props: { confirmed: readonly MobileRelayHost[] | null; refreshGen: number }) => {
      latest = useHostBots({
        client: stubClient,
        pairedHostId: 'pair-1',
        connState: 'connected',
        hostCapabilities: CAPABILITIES,
        hostLabel: 'My Mac',
        serverHosts: both,
        confirmedServerHosts: props.confirmed,
        rowsKey: 'same-rows',
        changeKey: 0,
        pairedChangeKey: 0,
        refreshGeneration: props.refreshGen
      })
      return null
    }
    const show = (confirmed: readonly MobileRelayHost[] | null, refreshGen: number) =>
      act(async () => {
        const el = createElement(Probe, { confirmed, refreshGen })
        if (renderer) {
          renderer.update(el)
        } else {
          renderer = create(el)
        }
      })

    // Unconfirmed persisted ready servers (e.g. failed discovery) never launch reads or retries.
    await show(null, 0)
    await act(async () => void (await vi.runAllTimersAsync()))
    expect([calls.get(LOCAL_EXECUTION_HOST_ID), calls.get(SERVER_A), latest.pending]).toEqual([
      1,
      undefined,
      false
    ])

    // SERVER_A exhausts into 'failed'; SERVER_B fails attempt 1 and sleeps in 'retrying' backoff.
    await show(onlyA, 0)
    await act(async () => void (await vi.runAllTimersAsync()))
    expect(latest.listings.find((e) => e.hostId === SERVER_A)?.kind).toBe('read-failed')
    await show(both, 0)
    await act(async () => void (await vi.advanceTimersByTimeAsync(100)))
    expect([calls.get(SERVER_B), latest.pending]).toEqual([1, true])

    // Pull-to-refresh retries both 'failed' (SERVER_A) and sleeping 'retrying' (SERVER_B) immediately.
    const localBefore = calls.get(LOCAL_EXECUTION_HOST_ID)
    failHosts.clear()
    await show(both, 1)
    await act(async () => void (await vi.advanceTimersByTimeAsync(100)))
    expect([
      calls.get(LOCAL_EXECUTION_HOST_ID),
      latest.pending,
      latest.listings.find((e) => e.hostId === SERVER_A)?.kind,
      latest.listings.find((e) => e.hostId === SERVER_B)?.kind
    ]).toEqual([localBefore, false, 'listed', 'listed'])
  })
})
