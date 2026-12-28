import { expect, it, vi } from 'vitest'
import { tryLiveStatusEdit } from '../../../persistence/terminal-topology/command-application/live-status-record-edit'
import type { CommandOf } from '#shared/workspace-layout/workspace-layout-command-types'
import { agentHookRuntimeDeps } from '../../../agent-hooks/runtime/agent-hook-runtime-deps'
import { AgentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { setupTerminals, WORKTREE_ID } from '../layout/orca-runtime-layout-owner-start-fixture'
import { recordFreshLaunch } from '../launch/launch-evidence'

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
  runtime.setPtyController({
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

// The window drops only the named ones; an unnamed dead terminal would go on counting as running.
it.each([true, false])(
  'names the terminals that did stop when another cannot, with the listing afterwards readable: %s',
  async (readable) => {
    const { runtime, terminals } = await setupTerminals(2)
    const [stopped, stuck] = terminals.map(({ ptyId }) => ptyId!)
    let stopping = false
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      listProcesses: async () => {
        if (stopping && !readable) {
          throw new Error('listing failed')
        }
        return (stopping ? [stuck] : [stopped, stuck]).map((id) => ({
          id,
          worktreeId: WORKTREE_ID,
          cwd: '',
          title: ''
        }))
      },
      stopAndWait: async (ptyId: string) => {
        stopping = true
        if (ptyId === stuck) {
          throw new Error('provider refused')
        }
        await runtime.parts.exits.onPtyExit(ptyId, 0)
        return true
      }
    })

    await expect(
      runtime.parts.stops.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`)
    ).rejects.toMatchObject({
      message: 'terminal_worktree_sleep_failed',
      stoppedPtyIds: [stopped]
    })
  }
)

it('stops nothing of a checkout that replaced the one the user confirmed', async () => {
  const { runtime } = await setupTerminals(1)
  const { catalog, stops } = runtime.parts
  const resolve = catalog.resolveWorkspaceSelector.bind(catalog)
  vi.spyOn(catalog, 'resolveWorkspaceSelector').mockImplementation(async (selector) => ({
    ...(await resolve(selector)),
    instanceId: 'new'
  }))
  const stopAndWait = vi.fn(async () => true)
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    stopAndWait
  })

  await expect(
    stops.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`, { instanceId: 'old' })
  ).rejects.toThrow('workspace_replaced')
  expect(stopAndWait).not.toHaveBeenCalled()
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
  runtime.setPtyController({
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
