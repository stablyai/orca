import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../src/shared/bots/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { Translate } from '../i18n/mobile-i18n'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  firstReadOutcomeKey,
  readyBotServers,
  retainFirstReadOutcomes,
  startBotListingReads,
  summarizeFirstReadProgress,
  withFirstReadOutcome,
  type HostBotFirstReadOutcome
} from './host-bot-first-reads'
import { shownHostBotListings, type HostBotListing, type ListedHostBots } from './host-bot-listing'
import type { ListingTarget } from './host-bot-listing-read'

const translate: Translate = (_key, fallback) => fallback
const SERVER_A: ExecutionHostId = 'runtime:alpha'
const SERVER_B: ExecutionHostId = 'runtime:beta'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: injected listing reads never access the client
const stubClient = {} as RpcClient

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

afterEach(() => {
  vi.useRealTimers()
})

describe('host bot first-read state machine invariants', () => {
  it('ignores late completions from a stopped reader and isolates replacement installations', async () => {
    const late = Promise.withResolvers<HostBotListing>()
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
          : late.promise
    })

    reader.read()
    await Promise.resolve()
    await Promise.resolve()
    const localKey = firstReadOutcomeKey('pair-1', LOCAL_EXECUTION_HOST_ID)
    const oldKey = firstReadOutcomeKey('pair-1', SERVER_A, 'inst-1')
    const newKey = firstReadOutcomeKey('pair-1', SERVER_A, 'inst-2')
    expect(outcomes.get(localKey)).toBe('answered')

    reader.stop()
    late.resolve(listed(SERVER_A, 'inst-1'))
    await Promise.resolve()
    await Promise.resolve()
    expect(outcomes.has(oldKey)).toBe(false)
    expect(updates).toHaveLength(1)

    const retained = retainFirstReadOutcomes(
      withFirstReadOutcome(outcomes, oldKey, 'answered'),
      new Set([localKey, newKey])
    )
    expect([...retained]).toEqual([[localKey, 'answered']])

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
      readListing: (attempt: number) => Promise<HostBotListing | null>,
      initial: ReadonlyMap<string, HostBotFirstReadOutcome> = new Map()
    ) => {
      let outcomes = initial
      let attempts = 0
      const reader = startBotListingReads({
        pairedHostId: 'pair-1',
        hosts: [target(SERVER_A, 'inst-a')],
        isAnswered: (k) => outcomes.get(k) === 'answered',
        setListings: () => {},
        setGroupsUnread: () => {},
        onOutcome: (k, o) => {
          outcomes = withFirstReadOutcome(outcomes, k, o)
        },
        readListing: () => readListing(++attempts)
      })
      reader.read()
      await vi.runAllTimersAsync()
      reader.stop()
      return [attempts, outcomes.get(serverKey)]
    }

    const exhausted = await runRead(async (attempt) => {
      if (attempt === 1) {
        throw new Error('timeout')
      }
      return null
    })
    expect(exhausted).toEqual([6, 'failed'])

    const update = await runRead(async () => ({
      kind: 'update-needed',
      hostId: SERVER_A,
      hostLabel: 'Alpha',
      installationId: 'inst-a'
    }))
    expect(update).toEqual([1, 'answered'])

    const refresh = await runRead(async () => null, new Map([[serverKey, 'answered']]))
    expect(refresh).toEqual([1, 'answered'])
  })

  it('keeps persisted servers out of live reads until discovery succeeds', () => {
    const stored = [relayHost(SERVER_A, 'Alpha')]
    const down = relayHost(SERVER_B, 'Beta', { relay: 'unavailable' })
    expect(readyBotServers(stored, null)).toEqual([])
    expect(readyBotServers(stored, [])).toEqual([])
    expect(readyBotServers(stored, undefined)).toEqual(stored)
    expect(readyBotServers(stored, [down])).toEqual([])
    expect(readyBotServers([], stored)).toEqual(stored)
  })

  it('retries exhausted and sleeping targets immediately on pull, leaving answered hosts alone', async () => {
    vi.useFakeTimers()
    const hosts = [target(LOCAL_EXECUTION_HOST_ID), target(SERVER_A), target(SERVER_B)]
    const key = (id: ExecutionHostId) => firstReadOutcomeKey('pair-1', id)
    let outcomes: ReadonlyMap<string, HostBotFirstReadOutcome> = new Map([
      [key(LOCAL_EXECUTION_HOST_ID), 'answered'],
      [key(SERVER_A), 'failed']
    ])
    let available = false
    const listings: ExecutionHostId[] = []
    const reader = startBotListingReads({
      pairedHostId: 'pair-1',
      hosts,
      isAnswered: (k) => outcomes.get(k) === 'answered',
      setListings: (update) => listings.push(...update([]).map((entry) => entry.hostId)),
      setGroupsUnread: () => {},
      onOutcome: (k, outcome) => {
        outcomes = withFirstReadOutcome(outcomes, k, outcome)
      },
      readListing: async (host) => (available ? listed(host.hostId) : null)
    })
    const progress = () =>
      summarizeFirstReadProgress({
        pairedHostId: 'pair-1',
        connected: true,
        paused: false,
        targets: hosts,
        outcomes,
        confirmedServerHosts: [],
        hydratedServerIds: new Set(),
        listings: []
      })
    reader.read([SERVER_B])
    await vi.advanceTimersByTimeAsync(0)
    expect(outcomes.get(key(SERVER_B))).toBe('retrying')
    expect([...progress().failedHostIds]).toEqual([SERVER_A])
    available = true
    reader.retry(outcomes)
    expect(outcomes.get(key(SERVER_A))).toBe('retrying')
    await vi.advanceTimersByTimeAsync(0)
    expect(progress().pending).toBe(false)
    expect(progress().failedHostIds.size).toBe(0)
    await vi.runAllTimersAsync()
    expect(listings).toEqual([SERVER_A, SERVER_B])
    reader.stop()
  })
})
