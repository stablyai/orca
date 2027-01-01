import { mkdtempSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { tryLiveStatusEdit } from '../../../persistence/terminal-topology/command-application/live-status-record-edit'
import { spawnWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import type { CommandOf } from '#shared/workspace-layout/workspace-layout-command-types'
import { agentHookRuntimeDeps } from '../../../agent-hooks/runtime/agent-hook-runtime-deps'
import { AgentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { setupTerminals, WORKTREE_ID } from '../layout/orca-runtime-layout-owner-start-fixture'
import { committingSpawn } from '../layout/bind-first-pane.test-fixture'
import { recordFreshLaunch } from '../launch/launch-evidence'
import { WORKSPACE_SELECTOR_NOT_FOUND } from '../../workspaces/catalog/workspace-selector-candidates'
import { holdInFlightWorktreeCreate } from '../../../workspaces/creation/worktree-create-in-flight'

const FIRST = 'repo-1::/workspace-a'
const SECOND = 'repo-1::/workspace-b'
const TERMINALS_EACH = 3

it('verifies a slept workspace although terminals of another one exit during each listing', async () => {
  const { runtime, terminals } = await setupTerminals(TERMINALS_EACH, undefined, [FIRST, SECOND])
  const live = new Map(
    terminals.map(({ ptyId }, index) => [ptyId!, index < TERMINALS_EACH ? FIRST : SECOND])
  )
  const stopsOfSecond: (() => Promise<void>)[] = []
  let firstStopped = 0
  let requested = 0
  let allRequested = (): void => {}
  const everyStopRequested = new Promise<void>((resolve) => (allRequested = resolve))
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    listProcesses: async () => {
      const listed = [...live].map(([id, worktreeId]) => ({ id, worktreeId, cwd: '', title: '' }))
      if (firstStopped === TERMINALS_EACH) {
        await stopsOfSecond.shift()?.()
      }
      return listed
    },
    stopAndWait: async (ptyId: string) => {
      const exit = async (): Promise<void> => {
        live.delete(ptyId)
        await runtime.parts.exits.onPtyExit(ptyId, 0)
      }
      const ofFirst = live.get(ptyId) === FIRST
      const stopped = ofFirst
        ? null
        : new Promise<void>((resolve) => stopsOfSecond.push(() => exit().then(resolve)))
      requested += 1
      if (requested === terminals.length) {
        allRequested()
      }
      await everyStopRequested
      if (ofFirst) {
        await exit()
        firstStopped += 1
      }
      await stopped
      return true
    }
  })

  const first = runtime.parts.stops.sleepTerminalsForWorktree(`id:${FIRST}`).finally(async () => {
    await Promise.all(stopsOfSecond.splice(0).map((stop) => stop()))
  })
  const slept = await Promise.all([
    first,
    runtime.parts.stops.sleepTerminalsForWorktree(`id:${SECOND}`)
  ])

  expect(slept).toMatchObject([{ postStopVerified: true }, { postStopVerified: true }])
})

it("keeps a slept agent's settings through a window's late copy of the report it slept with", async () => {
  const server = new AgentHookServer()
  const { runtime, store, terminals } = await setupTerminals(
    1,
    agentHookRuntimeDeps(server, { read: () => ({ kind: 'unobserved' }) }, () => ({}))
  )
  const ptyId = terminals[0]!.ptyId!
  const tabId = terminals[0]!.tabId!
  const paneKey = terminals[0]!.paneKey!
  const providerSession = { key: 'session_id' as const, id: 'session-a' }
  const config = { agentArgs: '--model opus', agentEnv: {} }
  server.setTerminalPaneLifecycle({
    ownsProcess: () => true,
    isStopping: () => false,
    isReversibleStop: () => true,
    isPlaced: () => true
  })
  server.recordLaunchResumeIdentity({
    paneKey,
    worktreeId: WORKTREE_ID,
    agentType: 'claude',
    providerSession,
    launchedAt: 1_000
  })
  recordFreshLaunch(runtime.parts.records.ptysById.get(ptyId)!, {
    agent: 'claude',
    token: 'launch-a',
    config
  })
  let running = true
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    listProcesses: async () =>
      running ? [{ id: ptyId, worktreeId: WORKTREE_ID, cwd: '', title: '' }] : [],
    stopAndWait: async () => {
      running = false
      server.settleTerminalPaneSleep(paneKey, ptyId)
      await runtime.parts.exits.onPtyExit(ptyId, 0)
      return true
    }
  })
  await runtime.parts.stops.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`)
  const saved = () => store.getWorkspaceSession().sleepingAgentSessionsByPaneKey?.[paneKey]
  const slept = saved()!
  expect(slept).toMatchObject({ origin: 'worktree-sleep', launchConfig: config })

  const copyOf = (updatedAt: number): CommandOf<'sleep'> & { tabId: string } => ({
    type: 'sleep',
    workspace: WORKTREE_ID,
    tabId,
    paneKeys: [paneKey],
    records: [
      {
        paneKey,
        tabId,
        worktreeId: WORKTREE_ID,
        agent: 'claude',
        providerSession,
        prompt: '',
        state: 'done',
        capturedAt: updatedAt,
        updatedAt,
        origin: 'live'
      }
    ],
    recordOnly: true
  })
  const deliver = (updatedAt: number) =>
    runtime.parts.layout.splitWorkspaces.applyClient(copyOf(updatedAt), undefined, undefined)
  const sleptRow = server.getStatusSnapshotForPane(paneKey)[0]!
  await deliver(sleptRow.receivedAt)
  expect(saved()).toEqual(slept)
  const repeated = tryLiveStatusEdit(
    ['local'],
    copyOf(sleptRow.receivedAt),
    false,
    () => store.getWorkspaceSession(),
    () => {
      throw new Error('Repeated copy edited the session')
    },
    () => false
  )
  expect(repeated).toEqual({ value: { ok: true, result: { slept: [paneKey] } }, persist: false })

  const session = store.getWorkspaceSession()

  // A newer report without settings is an agent restarted by hand: the old ones must not return.
  await deliver(sleptRow.receivedAt + 1)
  expect(saved()).toMatchObject({ origin: 'live' })
  expect(saved()).not.toHaveProperty('launchConfig')

  // The replacement is connected but still marked as starting when the matching copy arrives.
  store.parts.sessionSnapshots.setWorkspaceSession(session)
  runtime.parts.registry.registerPty(ptyId, WORKTREE_ID, null)
  runtime.parts.records.paneStarts.showRestored(paneKey, 'starting')
  await deliver(sleptRow.receivedAt)
  expect(saved()).toMatchObject({ origin: 'live' })
  expect(saved()).not.toHaveProperty('launchConfig')
})

it('stops a workspace the lookup misses only for a move, and not while it is being created', async () => {
  const { runtime, terminals } = await setupTerminals(1)
  const ptyId = terminals[0]!.ptyId!
  Object.assign(runtime.parts.catalog, {
    resolveWorkspaceSelector: async () => {
      throw new Error(WORKSPACE_SELECTOR_NOT_FOUND)
    }
  })
  let running = true
  let stops = true
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    listProcesses: async () =>
      running ? [{ id: ptyId, worktreeId: WORKTREE_ID, cwd: '', title: '' }] : [],
    stopAndWait: async () => {
      if (stops) {
        running = false
        await runtime.parts.exits.onPtyExit(ptyId, 0)
      }
      return stops
    }
  })
  const sleep = (savedIfUnlisted: boolean) =>
    runtime.parts.stops.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`, { savedIfUnlisted })

  await expect(sleep(false)).rejects.toThrow(WORKSPACE_SELECTOR_NOT_FOUND)
  const created = await holdInFlightWorktreeCreate('repo-1', '/workspace')
  await expect(sleep(true)).rejects.toThrow(WORKSPACE_SELECTOR_NOT_FOUND)
  created()
  expect(running).toBe(true)

  stops = false
  await expect(sleep(true)).rejects.toThrow(WORKSPACE_SELECTOR_NOT_FOUND)
  stops = true
  await expect(sleep(true)).resolves.toMatchObject({
    postStopVerified: true,
    stoppedPtyIds: [ptyId]
  })
  expect(running).toBe(false)
})

it('reopens a pane of a workspace the lookup misses on a click, unless an SSH host has its project too', async () => {
  const path = mkdtempSync(join(tmpdir(), 'orca-unlisted-'))
  const worktreeId = `repo-1::${path}`
  const { runtime, store, terminals, ownLaunchScope } = await setupTerminals(1, undefined, [
    worktreeId
  ])
  const { catalog, ptyHost, queries, workspaces } = runtime.parts
  const { ptyId, tabId, paneKey, handle } = terminals[0]!
  const leafId = Object.keys(
    store.getWorkspaceSession().terminalLayoutsByTabId[tabId!]!.ptyIdsByLeafId!
  )[0]!
  const missed = async () => {
    throw new Error(WORKSPACE_SELECTOR_NOT_FOUND)
  }
  Object.assign(store, { getRepoForHost: () => store.getRepo('repo-1') })
  Object.assign(catalog, {
    resolveWorkspaceSelector: missed,
    resolveGitWorktreeSelector: missed,
    resolveTerminalWorkspaceLaunchScope: ownLaunchScope
  })
  let running = true
  const startedIn: unknown[] = []
  ptyHost.setPtyController({
    spawn: committingSpawn(runtime, async ({ cwd, refuseSleptWorktree }) => {
      const release = await ptyHost.acquireWorktreeTerminalSpawn(
        spawnWorktreeTarget(worktreeId, null),
        { refuseSleptWorktree }
      )
      release()
      startedIn.push(cwd)
      return { id: 'reopened' }
    }),
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    listProcesses: async () => (running ? [{ id: ptyId!, worktreeId, cwd: '', title: '' }] : []),
    stopAndWait: async () => {
      running = false
      await runtime.parts.exits.onPtyExit(ptyId!, 0)
      return true
    }
  })
  await runtime.parts.stops.sleepTerminalsForWorktree(`id:${worktreeId}`, { savedIfUnlisted: true })
  const open = (automatic: boolean) =>
    workspaces.workspaceSleep.resumePane({ worktreeId, tabId: tabId!, leafId }, automatic)

  await expect(open(true)).rejects.toThrow('worktree_terminals_sleeping')
  const repos = store.getRepos()
  Object.assign(store, { getRepos: () => [...repos, { ...repos[0]!, connectionId: 'ssh-1' }] })
  await expect(open(false)).rejects.toThrow(WORKSPACE_SELECTOR_NOT_FOUND)
  Object.assign(ptyHost.expiredSshPaneLeases, { find: () => ({}) })
  await expect(queries.terminalPaneRecovery.recover(paneKey!, worktreeId, handle)).rejects.toThrow(
    WORKSPACE_SELECTOR_NOT_FOUND
  )
  expect(startedIn).toEqual([])
  Object.assign(store, { getRepos: () => repos })
  await expect(open(false)).resolves.toBe(true)
  expect(startedIn).toEqual([path])
  rmdirSync(path)
})

const HOST_STOP = { kind: 'operator_close' as const }
const OWN_EXIT = { kind: 'exited' as const, exitCode: 0 }

it.each([
  { ending: 'the given-up sleep, late', cause: HOST_STOP, kept: true },
  { ending: 'its own exit', cause: OWN_EXIT, kept: false },
  { ending: 'a close after the given-up sleep', cause: HOST_STOP, closed: true, kept: false },
  { ending: 'its own exit as a later process', cause: OWN_EXIT, later: true, kept: false }
])('keeps a tab asleep ($kept) whose shell ends by $ending', async (end) => {
  const { runtime, store, terminals } = await setupTerminals(1)
  const { ptyId, tabId, paneKey } = terminals[0]!
  const { exits, ptyHost, records, stops } = runtime.parts
  const runs = (incarnationId: string) =>
    Object.assign(records.ptysById.get(ptyId!)!, { incarnationId })
  runs('first')
  ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    listProcesses: async () => [{ id: ptyId!, worktreeId: WORKTREE_ID, cwd: '', title: '' }],
    stopAndWait: async () => false
  })
  await expect(stops.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`)).rejects.toThrow(
    'terminal_worktree_sleep_failed'
  )
  if (end.closed) {
    ptyHost.markPtyStopRequested(ptyId!)
  }
  const { incarnationId } = runs(end.later ? 'second' : 'first')
  await exits.onPtyExit(ptyId!, 0, incarnationId, {
    providerExitObserved: true,
    cause: end.cause
  })

  const tabIds = (store.getWorkspaceSession().tabsByWorktree[WORKTREE_ID] ?? []).map(({ id }) => id)
  expect(tabIds).toEqual(end.kept ? [tabId] : [])
  expect(records.paneStarts.startStatuses.peek(paneKey!)?.status).toBe(
    end.kept ? 'sleeping' : undefined
  )
})
