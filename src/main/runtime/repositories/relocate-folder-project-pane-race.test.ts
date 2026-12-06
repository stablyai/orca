import { mkdir, mkdtemp, realpath, rename, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { Store } from '../../persistence/loading-store/store'
import { makeTerminalTab } from '../../persistence/persistence-session-fixtures'
import {
  closeTestStores,
  createSqliteTestStore,
  makeRepo
} from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../orca-runtime'
import { RpcDispatcher } from '../rpc/dispatcher'
import { TERMINAL_LIFECYCLE_METHODS } from '../rpc/methods/terminal/terminal-lifecycle-methods'

const BUSY = 'A terminal in this project is starting or restarting. Try again.'
let sandbox: string
let oldPath: string
let newPath: string
let store: Store
let runtime: OrcaRuntimeService
let stopHeld: Promise<void> | undefined
let spawnHeld: Promise<void> | undefined
let cwdRequired = false
const spawns: { cwd?: string; command?: string }[] = []
const stops: string[] = []

const paneIn = (worktreeId: string, tabId: string, digit: string) => ({
  worktreeId,
  tabId,
  leafId: `${digit.repeat(8)}-1111-4111-8111-111111111111`
})
type Pane = ReturnType<typeof paneIn>
let pane: Pane
let moved: Pane
let other: Pane
const idOf = (target: Pane) => `${target.worktreeId}@@${target.tabId}`
const locate = () => runtime.updateProjectHostSetup({ setupId: 'proj', updates: { path: newPath } })
const bound = (target: Pane) =>
  store.getWorkspaceSession().terminalLayoutsByTabId[target.tabId]?.ptyIdsByLeafId?.[target.leafId]

beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-project-race-')))
  oldPath = join(sandbox, 'proj')
  newPath = join(sandbox, 'moved')
  const otherPath = join(sandbox, 'other')
  await mkdir(newPath)
  await mkdir(otherPath)
  store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
  runtime = new OrcaRuntimeService(store)
  store.addRepo(makeRepo({ id: 'proj', kind: 'folder', path: oldPath }))
  store.addRepo(makeRepo({ id: 'other', kind: 'folder', path: otherPath }))
  store.setWorktreeMeta(hostWorktreeTarget({ id: `proj::${oldPath}`, hostId: 'local' }), {
    displayName: 'Root'
  })
  pane = paneIn(`proj::${oldPath}`, 'agent', '1')
  moved = { ...pane, worktreeId: `proj::${newPath}` }
  other = paneIn(`other::${otherPath}`, 'elsewhere', '2')
  store.patchWorkspaceSession({
    tabsByWorktree: Object.fromEntries(
      [pane, other].map((p) => [
        p.worktreeId,
        [makeTerminalTab({ id: p.tabId, worktreeId: p.worktreeId, ptyId: idOf(p) })]
      ])
    ),
    terminalLayoutsByTabId: Object.fromEntries(
      [pane, other].map((p) => [
        p.tabId,
        {
          root: { type: 'leaf' as const, leafId: p.leafId },
          activeLeafId: p.leafId,
          expandedLeafId: null,
          ptyIdsByLeafId: { [p.leafId]: idOf(p) }
        }
      ])
    )
  })
  spawns.length = stops.length = 0
  stopHeld = spawnHeld = undefined
  cwdRequired = false
  let next = 0
  runtime.setPtyController({
    write: () => true,
    kill: (id) => {
      stops.push(id)
      return true
    },
    getForegroundProcess: async () => 'claude',
    stopAndWait: async (id) => {
      stops.push(id)
      await stopHeld
      return true
    },
    spawn: async (args) => {
      const id = `${args.worktreeId}@@new-${++next}`
      spawns.push({ cwd: args.cwd, command: args.command })
      await spawnHeld
      if (cwdRequired && !(await stat(args.cwd!).catch(() => null))) {
        throw new Error(`Working directory "${args.cwd}" does not exist.`)
      }
      // The host commits the pane binding before it answers; a pane that moved is refused.
      const saved = await store.persistPtyBinding(
        {
          worktreeId: args.worktreeId!,
          tabId: args.tabId!,
          leafId: args.leafId!,
          ptyId: id,
          mayCreate: false
        },
        'local'
      )
      if (!saved) {
        throw new Error('terminal_pane_owner_changed')
      }
      return { id }
    }
  })
})

afterEach(async () => {
  await closeTestStores()
  await rm(sandbox, { recursive: true, force: true })
})

const startPane = (target: Pane) => runtime.ensureRestoredPaneStarted(target)
const switchAccount = (target: Pane, stillCurrent?: () => Promise<boolean>) => {
  runtime.registerPty(idOf(target), target.worktreeId, null, target)
  return runtime.restartAgentPaneInPlace(
    idOf(target),
    { agent: 'claude', providerSession: { key: 'session_id', id: 'conversation' } },
    stillCurrent
  )
}

/** Locate waits on its database check; `begin` runs there, so the move lands on what it left open. */
async function locateOver(begin: () => Promise<void>): Promise<unknown> {
  const check = Promise.withResolvers<void>()
  const checking = vi
    .spyOn(runtime, 'assertAgentSessionStoreWritable')
    .mockReturnValueOnce(check.promise)
  const outcome = locate().then(
    () => 'moved',
    (error: Error) => error.message
  )
  await vi.waitFor(() => expect(checking).toHaveBeenCalled())
  await begin()
  check.resolve()
  return outcome
}

async function expectOneTerminalAfterLocate(spawned: number) {
  await locate()
  const started = await startPane(moved)
  expect(started?.id).toBe(bound(moved))
  expect(await startPane(moved)).toEqual(started)
  expect(spawns).toHaveLength(spawned)
}

it('keeps a pane start and a project move apart, whichever begins first', async () => {
  const held = Promise.withResolvers<void>()
  spawnHeld = held.promise
  let start!: ReturnType<typeof startPane>
  const during = await locateOver(async () => {
    start = startPane(pane)
  })
  await vi.waitFor(() => expect(spawns).toHaveLength(1))
  const after = await locate().catch((error: Error) => error.message)
  expect([during, after]).toEqual([BUSY, BUSY])

  held.resolve()
  expect(await start).toEqual({ id: bound(pane) })
  await expectOneTerminalAfterLocate(1)
})

it.each(['before its stop', 'during its stop', 'during its start'] as const)(
  'finishes an account switch before the project moves: %s',
  async (stage) => {
    const held = Promise.withResolvers<void>()
    const reached = Promise.withResolvers<void>()
    if (stage === 'during its stop') {
      stopHeld = held.promise
    } else if (stage === 'during its start') {
      spawnHeld = held.promise
    }
    let restart!: ReturnType<typeof switchAccount>
    const outcome = await locateOver(async () => {
      restart = switchAccount(pane, async () => {
        reached.resolve()
        await (stage === 'before its stop' ? held.promise : undefined)
        return true
      })
      await reached.promise
      await vi.waitFor(() =>
        expect([stops.length, spawns.length]).toEqual(
          { 'before its stop': [0, 0], 'during its stop': [1, 0], 'during its start': [1, 1] }[
            stage
          ]
        )
      )
    })
    expect(outcome).toBe(BUSY)

    held.resolve()
    expect(await restart).toEqual({ ok: true, ptyId: bound(pane) })
    expect(stops).toEqual([idOf(pane)])
    expect(spawns).toEqual([
      { cwd: oldPath, command: expect.stringMatching(/--resume.*conversation/) }
    ])
    await expectOneTerminalAfterLocate(1)
  }
)

it('starts the pane a Restart stopped before the project moves', async () => {
  runtime.registerPty(idOf(pane), pane.worktreeId, null, pane)
  let restart!: ReturnType<typeof runtime.applyLayoutCommand>
  const outcome = await locateOver(async () => {
    restart = runtime.applyLayoutCommand({
      type: 'restartPane',
      workspace: pane.worktreeId,
      tabId: pane.tabId,
      paneKey: `${pane.tabId}:${pane.leafId}`
    })
    for (let turn = 0; turn < 1000 && stops.length === 0; turn++) {
      await Promise.resolve()
    }
    expect([stops.length, spawns.length]).toEqual([1, 0])
  })
  expect(outcome).toBe(BUSY)
  expect(await restart).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(spawns).toHaveLength(1))
  await startPane(pane)
  await expectOneTerminalAfterLocate(1)
})

it.each([
  'folder already gone',
  'folder moved during the start',
  'failure being recorded'
] as const)('restarts a new tab that failed in the old folder: %s', async (order) => {
  cwdRequired = true
  const tab = paneIn(pane.worktreeId, 'fresh', '3')
  const { tabId, leafId } = tab
  const held = Promise.withResolvers<void>()
  const reached = Promise.withResolvers<void>()
  if (order === 'folder moved during the start') {
    await rename(newPath, oldPath)
  }
  if (order === 'failure being recorded') {
    const apply = runtime.applyLayoutCommand.bind(runtime)
    let writes = 0
    vi.spyOn(runtime, 'applyLayoutCommand').mockImplementation(async (command, run) => {
      if (command.type === 'createTerminalTab' && ++writes === 2) {
        reached.resolve()
        await held.promise
      }
      return apply(command, run)
    })
  } else {
    spawnHeld = held.promise
  }
  const created = runtime
    .startWindowTabTerminal(
      tab.worktreeId,
      { tabId, leafId },
      { tabCreate: { type: 'createTerminalTab', workspace: tab.worktreeId, tabId, leafId } }
    )
    .catch((error: Error) => error.message)
  await vi.waitFor(() => expect(spawns).toHaveLength(1))
  if (order === 'failure being recorded') {
    await reached.promise
  }
  if (order === 'folder moved during the start') {
    await rename(oldPath, newPath)
  }
  const outcome = await locate().catch((error: Error) => error.message)
  held.resolve()
  expect(await created).toContain(`"${oldPath}" does not exist`)
  expect(outcome).toBe(BUSY)

  await locate()
  const status = () => runtime['paneStartStatuses'].peek(`${tabId}:${leafId}`)
  await vi.waitFor(() => expect(bound(tab)).toBeDefined())
  await runtime.ensureRestoredPaneStarted({ ...tab, worktreeId: moved.worktreeId })
  expect(status()).toBeNull()
  expect(spawns.map(({ cwd }) => cwd)).toEqual([oldPath, newPath])
})

it('refuses a new tab the window sent before it learned of the move, and leaves no old workspace', async () => {
  const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_LIFECYCLE_METHODS })
  const newTab = (target: Pane) => {
    const { worktreeId: workspace, tabId, leafId } = target
    return dispatcher.dispatch(
      {
        id: tabId,
        authToken: 'local',
        method: 'terminal.create',
        params: {
          worktree: `id:${workspace}`,
          windowTab: true,
          tabId,
          leafId,
          windowTabCreate: { type: 'createTerminalTab', workspace, tabId, leafId }
        }
      },
      { caller: { kind: 'desktop' } }
    )
  }
  await locate()

  expect(await newTab(paneIn(pane.worktreeId, 'late', '4'))).toMatchObject({
    ok: true,
    result: { refused: 'workspace_not_found' }
  })
  expect(spawns).toEqual([])
  const fresh = paneIn(moved.worktreeId, 'fresh', '5')
  expect(await newTab(fresh)).toMatchObject({ ok: true, result: { terminal: { tabId: 'fresh' } } })
  expect(spawns).toMatchObject([{ cwd: newPath }])

  await store.flushPendingOrThrowAsync()
  await closeTestStores()
  store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
  const { tabsByWorktree, terminalLayoutsByTabId } = store.getWorkspaceSession()
  expect(tabsByWorktree).not.toHaveProperty([pane.worktreeId])
  expect(terminalLayoutsByTabId).not.toHaveProperty('late')
  expect(tabsByWorktree[moved.worktreeId].map(({ id }) => id)).toEqual(['agent', 'fresh'])
})

it('takes new tabs at the first location again once the project moves back', async () => {
  await locate()
  await rename(newPath, oldPath)
  await runtime.updateProjectHostSetup({ setupId: 'proj', updates: { path: oldPath } })
  const { worktreeId: workspace, tabId, leafId } = paneIn(pane.worktreeId, 'fresh', '5')
  const create = { type: 'createTerminalTab' as const, tabId, leafId }
  expect(await runtime.applyLayoutCommand({ ...create, workspace })).toMatchObject({ ok: true })
  expect(
    await runtime.applyLayoutCommand({ ...create, workspace: moved.worktreeId })
  ).toMatchObject({ ok: false, code: 'workspace_not_found' })
})

it("moves a project while another project's panes start and restart", async () => {
  const held = Promise.withResolvers<void>()
  stopHeld = held.promise
  let restart!: ReturnType<typeof switchAccount>
  const outcome = await locateOver(async () => {
    restart = switchAccount(other)
    await vi.waitFor(() => expect(stops).toHaveLength(1))
  })
  expect(outcome).toBe('moved')
  held.resolve()
  expect(await restart).toEqual({ ok: true, ptyId: bound(other) })
})
