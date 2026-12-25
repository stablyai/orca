// @vitest-environment happy-dom
// A teammate's window on a shared agent: Files opens on the agent's Home, read from the agent's host,
// in their own workspace there and on their view of the owner's, however the host's list arrives.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import {
  OWNER_VIEW_ACCOUNT,
  personWorkspaceKey
} from '../../../../shared/workspace/identity/person-workspace-key'
import { teammateViewHostId } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import type { SharedBotHostsState } from '../../../../shared/bots/shared-with-me/shared-bot-hosts'
import type { SharedHostLink } from '../../../../shared/remote-runtime/relay/client/shared-host-relay-link'
import { readFileExplorerDirectory } from '@/components/right-sidebar/file-explorer/tree/file-explorer-directory-listing'
import { offerTeamSharing } from '../hosts/shared-bot-hosts/team-sharing-offered.test-fixture'
import {
  installSharedBotHomeCatalog,
  SHARED_HOME_RETRY_MS
} from '../hosts/shared-bot-hosts/shared-bot-home-catalog'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../shared/remote-runtime/protocol/protocol-version'
import { clearRuntimeCompatibilityCache } from '../rpc/compatibility/runtime-compatibility-cache'
import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { openBotFromSidebar } from '@/components/bots/sidebar/rows/BotRow'
import { withTeammateViewGlobalsRouted } from '@/lib/workspace/persistence/workspace-session-view-routing'
import { endTeammateView } from './teammate-view-owner'

const HOST = 'shared-ivy'
const HOME = 'folder:f1'
const HOME_PATH = '/Users/owner/.orca/bots/ivy'
const OWNERS = personWorkspaceKey({
  folderWorkspaceId: 'f1',
  botId: 'ivy',
  accountId: OWNER_VIEW_ACCOUNT
})
const STATUS = {
  runtimeId: 'host-runtime',
  rendererGraphEpoch: 1,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  protocolVersion: RUNTIME_PROTOCOL_VERSION,
  deviceScope: 'runtime',
  capabilities: []
}
const HOME_ROW = makeFolderWorkspace({
  id: 'f1',
  name: 'Ivy',
  projectGroupId: 'bots',
  folderPath: HOME_PATH
})

type Sent = { selector: string; method: string; params?: unknown }
let sent: Sent[] = []
// How the host answers its folder list: with the Home, or not at all (still connecting, or failing).
let folderListAnswers = true
let sharing: Awaited<ReturnType<typeof offerTeamSharing>> | null = null
// Holds the host's folder list until released, as a slow host does.
let folderListHeld: Promise<void> | null = null
// The one host whose folder list is held; null holds every host's.
let folderListHeldFor: string | null = null

function shares(link: SharedHostLink): SharedBotHostsState {
  return {
    sharing: true,
    hosts: [
      {
        environmentId: HOST,
        shareId: 'share-1',
        botId: 'ivy',
        botName: 'Ivy',
        ownerName: 'Jo',
        link,
        holds: false,
        held: []
      }
    ]
  }
}

function answer(method: string): { ok: boolean; result?: unknown; error?: unknown } {
  switch (method) {
    case 'status.get':
      return { ok: true, result: STATUS }
    case 'files.readDir':
      return { ok: true, result: [{ name: 'SOUL.md', isDirectory: false, isSymlink: false }] }
    case 'projectGroup.list':
      return { ok: true, result: { projectGroups: [] } }
    case 'folderWorkspace.list':
      return folderListAnswers
        ? { ok: true, result: { folderWorkspaces: [HOME_ROW] } }
        : { ok: false, error: { code: 'unavailable', message: 'The host did not answer' } }
    default:
      return { ok: true, result: {} }
  }
}

async function shareThat(link: SharedHostLink): Promise<void> {
  sharing = await offerTeamSharing(shares(link))
}

beforeEach(() => {
  sent = []
  folderListAnswers = true
  folderListHeld = null
  folderListHeldFor = null
  vi.stubGlobal('api', {
    ...window.api,
    runtimeEnvironments: {
      ...window.api?.runtimeEnvironments,
      getStatus: vi.fn(async () => ({ id: 's', ok: true, result: STATUS })),
      call: vi.fn(async (args: Sent) => {
        sent.push(args)
        if (
          args.method === 'folderWorkspace.list' &&
          folderListHeld &&
          (folderListHeldFor === null || args.selector === folderListHeldFor)
        ) {
          await folderListHeld
        }
        return { id: 'r', ...answer(args.method), _meta: { runtimeId: 'host-runtime' } }
      })
    }
  })
  useAppStore.setState(useAppStore.getInitialState(), true)
})

afterEach(() => {
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
  sharing?.stop()
  sharing = null
  clearRuntimeCompatibilityCache()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** What Files shows for the active workspace: its root, and the names read there. */
async function filesTab(): Promise<{ root: string | null; names: string[] }> {
  const state = useAppStore.getState()
  const root =
    state.getKnownWorktreeById(
      state.activeWorktreeId!,
      state.activeWorkspaceExecutionHostId ?? undefined
    )?.path ?? null
  if (!root) {
    return { root, names: [] }
  }
  const listing = await readFileExplorerDirectory(state.activeWorktreeId, root, root)
  return { root, names: listing.entries.map((entry) => entry.name) }
}

const HOME_FILES = { root: HOME_PATH, names: ['SOUL.md'] }

/** Lets the reads a step started finish. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) {
    await Promise.resolve()
  }
}

it('lists the agent’s Home in the teammate’s own workspace, read from the agent’s host', async () => {
  await shareThat('live')
  useAppStore.setState({ folderWorkspaces: [{ ...HOME_ROW, executionHostId: `runtime:${HOST}` }] })
  useAppStore.getState().setActiveWorktree(HOME, `runtime:${HOST}`)
  expect(await filesTab()).toEqual(HOME_FILES)
  expect(sent.filter((call) => call.method === 'files.readDir')).toMatchObject([{ selector: HOST }])
})

it('lists the agent’s Home on the teammate’s view of the owner’s workspace', async () => {
  await shareThat('live')
  useAppStore.setState({ folderWorkspaces: [{ ...HOME_ROW, executionHostId: `runtime:${HOST}` }] })
  useAppStore.getState().setActiveWorktree(OWNERS, teammateViewHostId(OWNERS), {
    skipActivationSpawn: true
  })
  expect(await filesTab()).toEqual(HOME_FILES)
  expect(sent.filter((call) => call.method === 'files.readDir')).toMatchObject([
    { selector: `teammate-view:${OWNERS}` }
  ])
})

it('reads the Home again after the host’s folder list failed, until it lists', async () => {
  vi.useFakeTimers()
  await shareThat('live')
  folderListAnswers = false
  const stop = installSharedBotHomeCatalog(useAppStore, () => 0.5)
  try {
    useAppStore.getState().setActiveWorktree(HOME, `runtime:${HOST}`)
    await settle()
    expect(await filesTab()).toEqual({ root: null, names: [] })
    await vi.advanceTimersByTimeAsync(SHARED_HOME_RETRY_MS[0])
    expect(await filesTab()).toEqual({ root: null, names: [] })
    folderListAnswers = true
    await vi.advanceTimersByTimeAsync(SHARED_HOME_RETRY_MS[1])
    expect(await filesTab()).toEqual(HOME_FILES)
    // Listed: no more reads.
    const reads = sent.filter((call) => call.method === 'folderWorkspace.list').length
    await vi.advanceTimersByTimeAsync(SHARED_HOME_RETRY_MS.at(-1)! * 2)
    expect(sent.filter((call) => call.method === 'folderWorkspace.list')).toHaveLength(reads)
  } finally {
    stop()
  }
})

it('reads the Home once a share opened before its link was live comes up', async () => {
  await shareThat('connecting')
  const stop = installSharedBotHomeCatalog(useAppStore)
  try {
    useAppStore.getState().setActiveWorktree(HOME, `runtime:${HOST}`)
    await settle()
    expect(sent.filter((call) => call.method === 'folderWorkspace.list')).toEqual([])
    sharing!.publish(shares('live'))
    await vi.waitFor(async () => expect(await filesTab()).toEqual(HOME_FILES))
  } finally {
    stop()
  }
})

it('reads the Home again when the link comes back after a drop', async () => {
  await shareThat('live')
  folderListAnswers = false
  const stop = installSharedBotHomeCatalog(useAppStore)
  try {
    useAppStore.getState().setActiveWorktree(HOME, `runtime:${HOST}`)
    await settle()
    sharing!.publish(shares('offline'))
    folderListAnswers = true
    sharing!.publish(shares('live'))
    await vi.waitFor(async () => expect(await filesTab()).toEqual(HOME_FILES))
  } finally {
    stop()
  }
})

const folderReads = (): number =>
  sent.filter((call) => call.method === 'folderWorkspace.list').length

it('reads the Home for a view of the owner’s workspace opened before this window listed it', async () => {
  await shareThat('live')
  const stop = installSharedBotHomeCatalog(useAppStore)
  try {
    useAppStore.getState().setActiveWorktree(OWNERS, teammateViewHostId(OWNERS), {
      skipActivationSpawn: true
    })
    await vi.waitFor(async () => expect(await filesTab()).toEqual(HOME_FILES))
  } finally {
    stop()
  }
})

it('stops reading after its last wait while the host keeps failing, until the link comes back', async () => {
  vi.useFakeTimers()
  await shareThat('live')
  folderListAnswers = false
  const stop = installSharedBotHomeCatalog(useAppStore, () => 1)
  try {
    useAppStore.getState().setActiveWorktree(HOME, `runtime:${HOST}`)
    await vi.advanceTimersByTimeAsync(SHARED_HOME_RETRY_MS.reduce((sum, wait) => sum + wait, 0) * 2)
    expect(folderReads()).toBe(1 + SHARED_HOME_RETRY_MS.length)
    // Another change to the shared hosts, its link still live: nothing more.
    sharing!.publish({ ...shares('live'), requests: [] })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(folderReads()).toBe(1 + SHARED_HOME_RETRY_MS.length)
    folderListAnswers = true
    sharing!.publish(shares('offline'))
    sharing!.publish(shares('live'))
    await vi.advanceTimersByTimeAsync(0)
    expect(await filesTab()).toEqual(HOME_FILES)
  } finally {
    stop()
  }
})

it('reads nothing more once stopped while a read was out', async () => {
  vi.useFakeTimers()
  await shareThat('live')
  folderListAnswers = false
  let release = (): void => {}
  folderListHeld = new Promise((resolve) => (release = resolve))
  const stop = installSharedBotHomeCatalog(useAppStore)
  useAppStore.getState().setActiveWorktree(HOME, `runtime:${HOST}`)
  await vi.advanceTimersByTimeAsync(0)
  expect(folderReads()).toBe(1)
  stop()
  release()
  await vi.advanceTimersByTimeAsync(SHARED_HOME_RETRY_MS.at(-1)! * 4)
  expect(folderReads()).toBe(1)
})

const HOST_ID: ExecutionHostId = `runtime:${HOST}`
// An earlier share of the same agent, since ended: its host is no share now.
const ENDED_SHARE_HOST: ExecutionHostId = 'runtime:ended-share'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields a host's bots.list row carries.
const AGENT = {
  id: 'ivy',
  name: 'Ivy',
  hostId: 'local',
  folder: 'ivy',
  folderWorkspaceId: 'f1',
  agent: 'claude',
  paused: false,
  createdAt: 1,
  updatedAt: 1,
  notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null
} as unknown as Bot

/** Each host has listed the agent, as the sidebar's read leaves it. */
function hostListsAgent(hostIds: readonly ExecutionHostId[] = [HOST_ID]): void {
  setBotHostListing({
    hosts: [
      { hostId: 'local', state: 'live' },
      ...hostIds.map((hostId) => ({ hostId, state: 'live' as const }))
    ],
    updateNeeded: []
  })
  for (const hostId of hostIds) {
    publishBots([AGENT], { threadReplies: false, webhooks: undefined }, hostId)
  }
}

/** Startup's restore of a saved session whose active workspace is `worktreeId` on `hostId`. */
function restoreSaved(worktreeId: string, hostId: ExecutionHostId): void {
  useAppStore.getState().hydrateWorkspaceSession(
    {
      activeRepoId: null,
      activeWorktreeId: worktreeId,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a folder key, as saved.
      activeWorkspaceKey: worktreeId as never,
      activeWorkspaceExecutionHostId: hostId,
      activeTabId: null,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {}
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a folder key, as startup collects them.
    { additionalValidWorkspaceKeys: [worktreeId as never] }
  )
}

// Reads only: nothing here may move a tab or window on the agent's host.
const READ_METHODS = new Set([
  'status.get',
  'projectGroup.list',
  'folderWorkspace.list',
  'files.readDir'
])

it('moves a Home saved on an ended share’s host to the live share once it lists, and Files shows it with no click', async () => {
  restoreSaved(HOME, ENDED_SHARE_HOST)
  const stop = installSharedBotHomeCatalog(useAppStore)
  try {
    await shareThat('live')
    hostListsAgent()
    await vi.waitFor(async () => expect(await filesTab()).toEqual(HOME_FILES))
    expect(useAppStore.getState()).toMatchObject({
      activeWorktreeId: HOME,
      activeWorkspaceExecutionHostId: HOST_ID
    })
    expect(sent.filter((call) => !READ_METHODS.has(call.method))).toEqual([])
  } finally {
    stop()
  }
})

it('restores a Home saved on this computer on the live share’s host', async () => {
  await shareThat('live')
  hostListsAgent()
  const stop = installSharedBotHomeCatalog(useAppStore)
  try {
    restoreSaved(HOME, 'local')
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(HOST_ID)
    await vi.waitFor(async () => expect(await filesTab()).toEqual(HOME_FILES))
    expect(sent.filter((call) => !READ_METHODS.has(call.method))).toEqual([])
  } finally {
    stop()
  }
})

it('keeps the owner’s own Home on this computer', async () => {
  await shareThat('live')
  hostListsAgent()
  const own = 'folder:own-home'
  restoreSaved(own, 'local')
  expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe('local')
  useAppStore.getState().setActiveWorktree(own, 'local', { skipActivationSpawn: true })
  expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe('local')
})

it('leaves a Home no live share serves where it was saved, reading nothing', async () => {
  vi.useFakeTimers()
  const stop = installSharedBotHomeCatalog(useAppStore)
  try {
    restoreSaved(HOME, ENDED_SHARE_HOST)
    await shareThat('live')
    await vi.advanceTimersByTimeAsync(SHARED_HOME_RETRY_MS.at(-1)! * 4)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(ENDED_SHARE_HOST)
    expect(await filesTab()).toEqual({ root: null, names: [] })
    expect(folderReads()).toBe(0)
  } finally {
    stop()
  }
})

it('opens a listed shared agent’s Home from its row when this window lacks the Home row', async () => {
  await shareThat('live')
  hostListsAgent()
  const opened = vi.fn()
  expect(openBotFromSidebar(stampBotHost(HOST_ID, AGENT), opened)).toBe(true)
  await vi.waitFor(async () => expect(await filesTab()).toEqual(HOME_FILES))
  expect(opened).toHaveBeenCalledOnce()
  expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(HOST_ID)
})

it('saves and leaves a view of the owner’s workspace to the Home on the live share’s host', async () => {
  await shareThat('live')
  hostListsAgent()
  const saved = withTeammateViewGlobalsRouted(
    { activeWorktreeId: OWNERS, activeWorkspaceExecutionHostId: teammateViewHostId(OWNERS) },
    { activeWorktreeId: OWNERS, teammateViewReturnTarget: null },
    new Map()
  )
  expect(saved).toMatchObject({ activeWorktreeId: HOME, activeWorkspaceExecutionHostId: HOST_ID })
  useAppStore.getState().setActiveWorktree(OWNERS, teammateViewHostId(OWNERS), {
    skipActivationSpawn: true
  })
  endTeammateView(HOME, 'agent-row')
  expect(useAppStore.getState()).toMatchObject({
    activeWorktreeId: HOME,
    activeWorkspaceExecutionHostId: HOST_ID
  })
})

// Two shares of the same agent, as after a re-share: each lists the same Home.
const SECOND = 'shared-ivy-2'
const SECOND_ID: ExecutionHostId = `runtime:${SECOND}`

function twoShares(first: SharedHostLink, second: SharedHostLink): SharedBotHostsState {
  const [view] = shares(first).hosts
  return {
    sharing: true,
    hosts: [view, { ...view, environmentId: SECOND, shareId: 'share-2', link: second }]
  }
}

it('restores the Home on the live share when the first listed share is away', async () => {
  sharing = await offerTeamSharing(twoShares('offline', 'live'))
  hostListsAgent([HOST_ID, SECOND_ID])
  restoreSaved(HOME, 'local')
  expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(SECOND_ID)
})

it('keeps a live share or a paired server the user chose for the Home', async () => {
  sharing = await offerTeamSharing(twoShares('live', 'live'))
  hostListsAgent([HOST_ID, SECOND_ID])
  useAppStore.getState().setActiveWorktree(HOME, SECOND_ID, { skipActivationSpawn: true })
  expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(SECOND_ID)
  const paired: ExecutionHostId = 'runtime:paired-server'
  useAppStore.setState({ folderWorkspaces: [{ ...HOME_ROW, executionHostId: paired }] })
  useAppStore.getState().setActiveWorktree(HOME, paired, { skipActivationSpawn: true })
  expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(paired)
})

it('leaves a Home whose only share is away where it was saved', async () => {
  const stop = installSharedBotHomeCatalog(useAppStore)
  try {
    restoreSaved(HOME, ENDED_SHARE_HOST)
    await shareThat('offline')
    hostListsAgent()
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(ENDED_SHARE_HOST)
  } finally {
    stop()
  }
})

it('reads the surviving share’s Home when a share ends while its read is out', async () => {
  vi.useFakeTimers()
  sharing = await offerTeamSharing(twoShares('live', 'live'))
  hostListsAgent([HOST_ID, SECOND_ID])
  let release = (): void => {}
  folderListHeld = new Promise((resolve) => (release = resolve))
  folderListHeldFor = HOST
  const stop = installSharedBotHomeCatalog(useAppStore)
  try {
    useAppStore.getState().setActiveWorktree(HOME, HOST_ID, { skipActivationSpawn: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(sent.filter((call) => call.method === 'folderWorkspace.list')).toMatchObject([
      { selector: HOST }
    ])
    sharing.publish({
      ...twoShares('live', 'live'),
      hosts: twoShares('live', 'live').hosts.slice(1)
    })
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(SECOND_ID)
    expect(await filesTab()).toEqual(HOME_FILES)
    expect(sent.filter((call) => !READ_METHODS.has(call.method))).toEqual([])
  } finally {
    stop()
  }
})

it('moves only the Home’s host when it heals, keeping this window’s picks', async () => {
  restoreSaved(HOME, ENDED_SHARE_HOST)
  useAppStore.setState({ activePendingCreationId: 'pending-1', activeTabId: 'tab-1' })
  const stop = installSharedBotHomeCatalog(useAppStore)
  try {
    await shareThat('live')
    hostListsAgent()
    expect(useAppStore.getState()).toMatchObject({
      activeWorktreeId: HOME,
      activeWorkspaceExecutionHostId: HOST_ID,
      activePendingCreationId: 'pending-1',
      activeTabId: 'tab-1'
    })
  } finally {
    stop()
  }
})

it('saves a view’s return to the Home on the live share, not the ended one it was left from', async () => {
  await shareThat('live')
  hostListsAgent()
  const saved = withTeammateViewGlobalsRouted(
    { activeWorktreeId: OWNERS, activeWorkspaceExecutionHostId: teammateViewHostId(OWNERS) },
    {
      activeWorktreeId: OWNERS,
      teammateViewReturnTarget: {
        worktreeId: HOME,
        workspaceKey: HOME,
        executionHostId: ENDED_SHARE_HOST,
        activeRepoId: null
      }
    },
    new Map()
  )
  expect(saved).toMatchObject({ activeWorktreeId: HOME, activeWorkspaceExecutionHostId: HOST_ID })
})

it('finds a paired agent’s Home on its server for a view of a person’s workspace', () => {
  const paired: ExecutionHostId = 'runtime:paired-server'
  useAppStore.setState({ folderWorkspaces: [{ ...HOME_ROW, executionHostId: paired }] })
  const state = useAppStore.getState()
  expect(state.getKnownWorktreeById(OWNERS)?.path).toBe(HOME_PATH)
})

it('drops a row open still reading the host once the user went elsewhere', async () => {
  await shareThat('live')
  hostListsAgent()
  let release = (): void => {}
  folderListHeld = new Promise((resolve) => (release = resolve))
  const opened = vi.fn()
  expect(openBotFromSidebar(stampBotHost(HOST_ID, AGENT), opened)).toBe(true)
  await vi.waitFor(() => expect(folderReads()).toBe(1))
  useAppStore.setState({
    folderWorkspaces: [{ ...HOME_ROW, id: 'elsewhere', executionHostId: 'local' }]
  })
  useAppStore.getState().setActiveWorktree('folder:elsewhere', 'local', {
    skipActivationSpawn: true
  })
  release()
  await settle()
  expect(useAppStore.getState().activeWorktreeId).toBe('folder:elsewhere')
  expect(opened).not.toHaveBeenCalled()
})
