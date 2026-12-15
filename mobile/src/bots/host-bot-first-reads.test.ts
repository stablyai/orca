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
import { composeWorktreeHostIdentity } from '../../../src/shared/worktree/host-qualified-identity'
import type { Translate } from '../i18n/mobile-i18n'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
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
import { buildHostBotSections } from './host-bot-sections'
import { useHostBots, type HostBotsResult } from './use-host-bots'

const readHostBotListingMock = vi.hoisted(() => vi.fn())
const readKeptServerBotListingsMock = vi.hoisted(() => vi.fn(async () => []))

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))
vi.mock('./host-bot-listing-read', async (importOriginal) => {
  const actual = await importOriginal<typeof HostBotListingReadModule>()
  return { ...actual, readHostBotListing: readHostBotListingMock }
})
vi.mock('./kept-server-bot-listings', () => ({
  readKeptServerBotListings: readKeptServerBotListingsMock,
  keepServerBotListing: vi.fn()
}))
vi.mock('../i18n/use-mobile-translation', () => ({ useMobileTranslation: () => translate }))

const translate: Translate = (_key, fallback, options) =>
  options
    ? Object.entries(options).reduce(
        (text, [name, value]) => text.replaceAll(`{{${name}}}`, String(value)),
        fallback
      )
    : fallback

const SERVER_A: ExecutionHostId = 'runtime:alpha'
const SERVER_B: ExecutionHostId = 'runtime:beta'
const SERVER_C: ExecutionHostId = 'runtime:gamma'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub client only passed to mocked readHostBotListing
const stubClient = { sendRequest: vi.fn() } as unknown as RpcClient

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
  overrides: Partial<MobileRelayHost> = {}
): MobileRelayHost => ({
  hostId,
  label,
  health: 'available',
  relay: 'ready',
  installationId: `inst-${hostId}`,
  ...overrides
})

const botHomeRow = (worktreeId: string, hostId: ExecutionHostId): Worktree => ({
  worktreeId,
  hostId,
  repoId: 'repo',
  repo: 'repo',
  branch: 'main',
  displayName: worktreeId,
  path: `/${worktreeId}`,
  liveTerminalCount: 0,
  hasAttachedPty: false,
  unread: false,
  isPinned: false,
  linkedPR: null,
  workspaceKind: 'folder-workspace',
  botHome: true
})

const buildSections = (
  listings: readonly HostBotListing[],
  extra: { rows?: readonly Worktree[]; loading?: boolean; showLoading?: boolean } = {}
) =>
  buildHostBotSections({
    rows: extra.rows ?? [],
    listings,
    loading: extra.loading,
    showLoading: extra.showLoading,
    collapsedGroups: new Set(),
    repoHostIdByRepoId: new Map(),
    search: '',
    drawRow: (row) => ({ row, view: {} }),
    pairedHostId: 'pair-1',
    chatTrees: new Map(),
    chatFolds: {},
    chatSteps: {},
    t: translate
  })

let renderer: ReactTestRenderer | undefined

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.useRealTimers()
  readHostBotListingMock.mockReset()
  readKeptServerBotListingsMock.mockReset()
  readKeptServerBotListingsMock.mockResolvedValue([])
})

describe('host bot first-read outcome map and reader invariants', () => {
  it('ignores late completions from a stopped reader and prevents an old installation from settling a replacement', async () => {
    let resolveLate!: (value: HostBotListing | null) => void
    const latePromise = new Promise<HostBotListing | null>((resolve) => {
      resolveLate = resolve
    })
    const listingsUpdates: HostBotListing[][] = []
    const outcomes = new Map<string, HostBotFirstReadOutcome>()

    const reader = startBotListingReads({
      pairedHostId: 'pair-1',
      hosts: [target(LOCAL_EXECUTION_HOST_ID), target(SERVER_A, 'inst-1')],
      isAnswered: (key) => outcomes.get(key) === 'answered',
      setListings: (update) => listingsUpdates.push([...update([])]),
      setGroupsUnread: () => {},
      onOutcome: (key, outcome) => {
        outcomes.set(key, outcome)
      },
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
    expect(outcomes.has(oldKey)).toBe(false)

    reader.stop()
    resolveLate(listed(SERVER_A, 'inst-1'))
    await Promise.resolve()
    await Promise.resolve()
    expect(outcomes.has(oldKey)).toBe(false)
    expect(listingsUpdates).toHaveLength(1)

    const retained = retainFirstReadOutcomes(
      withFirstReadOutcome(outcomes, oldKey, 'answered'),
      new Set([localKey, newKey])
    )
    expect(retained.get(localKey)).toBe('answered')
    expect(retained.has(oldKey)).toBe(false)
    expect(retained.has(newKey)).toBe(false)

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

  it('schedules bounded retries on failed first server reads, clears pending on exhaustion, and never retries update-needed or refresh failures', async () => {
    vi.useFakeTimers()
    const serverTarget = target(SERVER_A, 'inst-a')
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
        hosts: [serverTarget],
        isAnswered: (key) => outcomes.get(key) === 'answered',
        setListings: () => {},
        setGroupsUnread: () => {},
        onOutcome: (key, outcome) => {
          recorded.push(outcome)
          outcomes = withFirstReadOutcome(outcomes, key, outcome)
        },
        readListing: () => {
          attempts += 1
          return readListing()
        }
      })
      reader.read()
      await vi.runAllTimersAsync()
      return { reader, getAttempts: () => attempts, getOutcomes: () => outcomes, recorded }
    }

    let failCalls = 0
    const failedRun = await runRead(async () => {
      failCalls += 1
      if (failCalls === 1) {
        throw new Error('timeout')
      }
      return null
    })
    expect(failedRun.getAttempts()).toBe(6)
    expect(failedRun.recorded).toEqual([
      'retrying',
      'retrying',
      'retrying',
      'retrying',
      'retrying',
      'failed'
    ])
    expect(failedRun.getOutcomes().get(serverKey)).toBe('failed')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(failedRun.getAttempts()).toBe(6)
    failedRun.reader.stop()

    const updateRun = await runRead(async () => ({
      kind: 'update-needed',
      hostId: SERVER_A,
      hostLabel: 'Alpha',
      installationId: 'inst-a'
    }))
    expect(updateRun.getAttempts()).toBe(1)
    expect(updateRun.getOutcomes().get(serverKey)).toBe('answered')
    updateRun.reader.stop()

    const refreshRun = await runRead(async () => null, new Map([[serverKey, 'answered']]))
    expect(refreshRun.getAttempts()).toBe(1)
    expect(refreshRun.getOutcomes().get(serverKey)).toBe('answered')
    refreshRun.reader.stop()
  })

  it('retries only failed targets on pull-to-refresh even when worktree IDs are unchanged', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let serverShouldFail = true
    const callsByHost = new Map<ExecutionHostId, number>()
    readHostBotListingMock.mockImplementation(async (host: ListingTarget) => {
      callsByHost.set(host.hostId, (callsByHost.get(host.hostId) ?? 0) + 1)
      if (host.hostId === LOCAL_EXECUTION_HOST_ID) {
        return listed(LOCAL_EXECUTION_HOST_ID)
      }
      return serverShouldFail ? null : listed(SERVER_A, 'inst-a')
    })

    const readyHost = relayHost(SERVER_A, 'Alpha', { installationId: 'inst-a' })
    const capabilities = [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY]
    const hosts = [readyHost]
    let latest!: HostBotsResult
    function Probe(props: { refreshGeneration: number }) {
      latest = useHostBots({
        client: stubClient,
        pairedHostId: 'pair-1',
        connState: 'connected',
        hostCapabilities: capabilities,
        hostLabel: 'My Mac',
        serverHosts: hosts,
        confirmedServerHosts: hosts,
        rowsKey: 'same-rows',
        changeKey: 0,
        pairedChangeKey: 0,
        refreshGeneration: props.refreshGeneration
      })
      return null
    }

    await act(async () => {
      renderer = create(createElement(Probe, { refreshGeneration: 0 }))
    })
    await act(async () => {
      await vi.runAllTimersAsync()
    })
    expect(callsByHost.get(LOCAL_EXECUTION_HOST_ID)).toBe(1)
    expect(callsByHost.get(SERVER_A)).toBe(6)
    expect(latest.pending).toBe(false)
    expect(latest.listings.find((entry) => entry.hostId === SERVER_A)).toEqual({
      kind: 'read-failed',
      hostId: SERVER_A,
      hostLabel: 'Alpha',
      keepFoldersInProjects: true
    })

    serverShouldFail = false
    await act(async () => {
      renderer?.update(createElement(Probe, { refreshGeneration: 1 }))
    })
    await act(async () => {
      await vi.runAllTimersAsync()
    })
    expect(callsByHost.get(LOCAL_EXECUTION_HOST_ID)).toBe(1)
    expect(callsByHost.get(SERVER_A)).toBe(7)
    expect(latest.pending).toBe(false)
    expect(latest.listings.find((entry) => entry.hostId === SERVER_A)?.kind).toBe('listed')
  })

  it('classifies unconfirmed, connecting, failed, disconnected, blocked, WSL, and update-needed hosts with stable footer order', () => {
    const waitingHost = relayHost(SERVER_A, 'Omarchy', {
      health: 'connecting',
      relay: 'unavailable'
    })
    const availableNoRelay = relayHost('runtime:no-relay', 'Studio', {
      health: 'available',
      relay: 'unavailable'
    })
    const disconnectedHost = relayHost(SERVER_B, 'Linux Box', {
      health: 'disconnected',
      relay: 'unavailable'
    })
    const blockedHost = relayHost('runtime:blocked', 'Blocked Host', {
      health: 'blocked',
      relay: 'unavailable'
    })
    const wslStopped = relayHost('runtime:wsl-stop', 'Ubuntu', {
      health: 'connecting',
      relay: 'unavailable',
      stoppedOnDesktop: true
    })
    const wslUnavailable = relayHost('runtime:wsl-unavail', 'Debian', {
      health: 'connecting',
      relay: 'unavailable',
      unavailableOnDesktop: true
    })
    const updateHost = relayHost('runtime:old', 'Old Server', {
      health: 'disconnected',
      relay: 'update-needed'
    })
    const failedReady = relayHost(SERVER_C, 'M4Air', { health: 'available', relay: 'ready' })

    expect(
      shownHostBotListings([], [disconnectedHost, waitingHost], translate, {
        confirmedServerHosts: null,
        hydratedServerIds: new Set([SERVER_A, SERVER_B])
      })
    ).toEqual([])
    expect(
      shownHostBotListings([], [disconnectedHost], translate, {
        confirmedServerHosts: [disconnectedHost],
        hydratedServerIds: new Set()
      })
    ).toEqual([])

    const allConfirmed = [
      waitingHost,
      availableNoRelay,
      disconnectedHost,
      blockedHost,
      wslStopped,
      wslUnavailable,
      updateHost,
      failedReady
    ]
    const shown = shownHostBotListings([], allConfirmed, translate, {
      confirmedServerHosts: allConfirmed,
      hydratedServerIds: new Set<ExecutionHostId>(allConfirmed.map((host) => host.hostId)),
      failedHostIds: new Set([SERVER_C])
    })
    expect(shown).toEqual([
      { kind: 'unreachable', hostId: SERVER_A, hostLabel: 'Omarchy', reason: 'waiting' },
      { kind: 'unreachable', hostId: 'runtime:no-relay', hostLabel: 'Studio', reason: 'waiting' },
      { kind: 'unreachable', hostId: SERVER_B, hostLabel: 'Linux Box', reason: 'disconnected' },
      {
        kind: 'unreachable',
        hostId: 'runtime:blocked',
        hostLabel: 'Blocked Host',
        reason: 'blocked'
      },
      {
        kind: 'unreachable',
        hostId: 'runtime:wsl-stop',
        hostLabel: 'Ubuntu',
        reason: 'wsl-stopped'
      },
      {
        kind: 'unreachable',
        hostId: 'runtime:wsl-unavail',
        hostLabel: 'Debian',
        reason: 'wsl-unavailable'
      },
      { kind: 'update-needed', hostId: 'runtime:old', hostLabel: 'Old Server' },
      { kind: 'read-failed', hostId: SERVER_C, hostLabel: 'M4Air', keepFoldersInProjects: true }
    ])

    const waitingHome = botHomeRow('folder:h-wait', SERVER_A)
    const failedHome = botHomeRow('folder:h-fail', SERVER_C)
    const built = buildSections([listed(LOCAL_EXECUTION_HOST_ID), shown[0], shown[2], shown[7]], {
      rows: [waitingHome, failedHome]
    })
    expect(
      built.listedIdentities.has(composeWorktreeHostIdentity(SERVER_A, waitingHome.worktreeId))
    ).toBe(true)
    expect(
      built.listedIdentities.has(composeWorktreeHostIdentity(SERVER_C, failedHome.worktreeId))
    ).toBe(false)
    expect(built.sections[0]?.endLines?.map((line) => line.key)).toEqual([
      `unlisted:${SERVER_A}`,
      `unlisted:${SERVER_B}`,
      `unlisted:${SERVER_C}`
    ])

    const settledA = buildSections(
      [
        listed(LOCAL_EXECUTION_HOST_ID),
        listed(SERVER_A, waitingHost.installationId),
        shown[2],
        shown[7]
      ],
      { rows: [waitingHome, failedHome] }
    )
    expect(settledA.sections[0]?.endLines?.map((line) => line.key)).toEqual([
      `unlisted:${SERVER_B}`,
      `unlisted:${SERVER_C}`
    ])

    const loadingEmpty = buildSections([], { loading: true, showLoading: true })
    expect(loadingEmpty.sections).toHaveLength(1)
    expect(loadingEmpty.sections[0]?.loading).toBe(true)
    expect(loadingEmpty.sections[0]?.count).toBe(0)
    expect(loadingEmpty.sections[0]?.newBotHostId).toBeUndefined()
    expect(loadingEmpty.sections[0]?.endLines).toBeUndefined()

    const settledEmpty = buildSections([listed(LOCAL_EXECUTION_HOST_ID)], { loading: false })
    expect(settledEmpty.sections[0]?.newBotHostId).toBe(LOCAL_EXECUTION_HOST_ID)
    expect(settledEmpty.sections[0]?.endLines?.map((line) => line.key)).toEqual(['no-bots'])
  })
})
