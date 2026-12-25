// Orca's own move and a drive-path conversion pause through the same driver, over a real chat host.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HOST_TEST_SESSION as SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type * as AppWindowRegistry from '../../window/app-window-registry'
import { pauseWslMoveScope } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-pause'
import { quiesceWslMove } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-quiesce'
import type { WslMoveCutover } from '../../../shared/wsl-move/wsl-move-cutover'

let rig: QueuedMessageTestRig
let beforeSleep: () => Promise<unknown>
let sleeps: number

vi.mock('electron', () => ({
  app: { getPath: () => '/unused' },
  ipcMain: { handle: () => {}, removeHandler: () => {} }
}))
vi.mock('../../persistence/moving-wsl-projects/startup/wsl-move-main-registration', () => ({
  ensureWslMoveStartupRegisteredInMain: () => {}
}))
vi.mock('../../window/app-window-registry', async (importOriginal) => ({
  ...(await importOriginal<typeof AppWindowRegistry>()),
  mainWindow: () => ({})
}))
// The window's half of the pause; the chats go through the host's own project-move sleep.
vi.mock('../../window/renderer-relays/project-move-pause', () => ({
  pauseWorkspacesForProjectMove: async (_window: unknown, _runtime: unknown, ids: string[]) => {
    sleeps += 1
    await beforeSleep()
    return Promise.all(
      ids.map(async (worktreeId) => {
        const slept = await rig.host.sleepWorkspace(worktreeId, false, undefined, undefined, true)
        const refusals = (slept.failures ?? []).flatMap(({ moveRefusal }) => moveRefusal ?? [])
        return {
          worktreeId,
          chatFailed: (slept.failures ?? []).length > 0,
          ...(refusals.length > 0 ? { chatMoveRefusals: refusals } : {}),
          receipts: [{ executionHostId: 'local', stoppedSessionIds: slept.stoppedSessionIds }]
        }
      })
    )
  }
}))

const { createWslMoveDriverDeps } = await import('./wsl-move-driver-wiring')

beforeEach(async () => {
  beforeSleep = async () => {}
  sleeps = 0
  rig = await createQueuedMessageTestRig({ restartable: true })
  setStructuredAgentSessionHost(rig.host)
})
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig.dispose()
})

const workspaceId = () => rig.store.getConversation(SESSION)!.location.workspaceId
const agent = () => rig.host.collaboratorsForTests().sessions.get(SESSION)?.child

/** Leaves the chat's agent running with nothing to do. */
async function finishATurn(): Promise<void> {
  await rig.settleAccepted(await rig.workingSend(), 'one')
  await vi.waitFor(async () =>
    expect(await rig.host.sleepWorkspace.moveBlockingChats([workspaceId()])).toEqual([])
  )
}

function driverDeps(use: 'move' | 'pause-only') {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pause reads only these.
  const store = {
    getRepos: () => [],
    getSettings: () => ({}),
    getWorkspaceSession: () => ({ tabsByWorktree: {}, terminalLayoutsByTabId: {} }),
    listAutomationRuns: () => []
  } as unknown as Store
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pause reads only these.
  const runtime = {
    ensureStructuredAgentSessionHost: async () => {},
    wslMoveTerminals: { list: () => [] },
    getExistingOrchestrationDb: () => null
  } as unknown as OrcaRuntimeService
  const deps = createWslMoveDriverDeps(store, runtime, use === 'move' ? 'automatic' : 'user', use)
  return { ...deps, quiesce: { ...deps.quiesce, wait: async () => {} } }
}

const scope = () => ({
  workspaceIds: [workspaceId()],
  workspaceKeys: new Set([workspaceId()])
})
const pause = (use: 'move' | 'pause-only') => pauseWslMoveScope(driverDeps(use), scope())

const blockedByChat = () => ({
  code: 'wsl_move_terminals_blocked',
  blockers: [
    {
      kind: 'agent-working',
      ids: [SESSION],
      actions: ['wait', 'end', 'skip-project'],
      chats: [{ sessionId: SESSION, workspaceId: workspaceId() }]
    }
  ]
})

it.each(['move', 'pause-only'] as const)(
  'waits for a chat mid-turn instead of stopping it (%s)',
  async (use) => {
    await rig.workingSend()
    await expect(pause(use)).resolves.toMatchObject(blockedByChat())
    expect(sleeps).toBe(0)
    expect(agent()).toBeTruthy()
  }
)

it('keeps a chat that starts a turn after the check, and names it', async () => {
  await finishATurn()
  beforeSleep = () => (sleeps === 1 ? rig.workingSend() : Promise.resolve())
  await expect(pause('move')).resolves.toMatchObject(blockedByChat())
  expect(sleeps).toBeGreaterThan(0)
  expect(agent()).toBeTruthy()
})

it('pauses a chat whose agent is running but idle', async () => {
  await finishATurn()
  expect(agent()).toBeTruthy()
  await expect(pause('move')).resolves.toEqual({ panes: [] })
  expect(agent()).toBeFalsy()
})

it('waits for a chat whose agent is still starting', async () => {
  await finishATurn()
  await expect(pause('move')).resolves.toEqual({ panes: [] })
  expect(agent()).toBeFalsy()
  const started = rig.starts.mock.calls.length
  const release = rig.holdNextStart()
  try {
    await rig.send('work on this').result
    await vi.waitFor(() => expect(rig.starts).toHaveBeenCalledTimes(started + 1))
    await expect(pause('move')).resolves.toMatchObject(blockedByChat())
    expect(sleeps).toBe(1)
  } finally {
    release()
  }
})

it('refuses when the chats cannot be read', async () => {
  setStructuredAgentSessionHost(null)
  await expect(pause('move')).resolves.toMatchObject({
    code: 'wsl_move_terminals_blocked',
    blockers: [{ kind: 'unverifiable', actions: ['wait', 'skip-project'] }]
  })
  expect(sleeps).toBe(0)
})

it('lifts the fence instead of pausing when a message restarts a chat after its Sleep', async () => {
  await finishATurn()
  const deps = driverDeps('move')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused quiesce reads only these.
  const prepared = {
    phase: 'prepared',
    migrationId: 'm-1',
    journalKey: 'chat-after-sleep',
    manifest: { source: { distro: 'Ubuntu' } }
  } as unknown as WslMoveCutover
  const fenced = new Set<string>()
  const result = await quiesceWslMove(
    prepared,
    { ...scope(), panes: [] },
    {
      ...deps.quiesce,
      gateInputs: () => deps.gateInputs(scope()),
      captureRestoreHints: async () => {
        await rig.workingSend()
        return { hints: [], unreadablePaneKeys: [], noCwdPaneKeys: [], staleCwdPaneKeys: [] }
      },
      proveExited: async () => ({ verdict: 'exited' }),
      writeCutover: (cutover) => fenced.add(cutover.migrationId),
      removeCutover: (id) => fenced.delete(id),
      now: () => new Date(0)
    }
  )
  expect(result).toMatchObject({
    outcome: 'refused',
    reason: 'terminals-blocked',
    blockers: blockedByChat().blockers,
    fenceLifted: true
  })
  expect([...fenced]).toEqual([])
})
