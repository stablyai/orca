import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as processTableSnapshotReader from '#shared/process-observation/tables/process-table-snapshot-reader'
import * as windowsProcessTable from '../../../windows/windows-process-table'
import { OrcaRuntimeService } from '../../orca-runtime'
import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { HEADLESS_RUNTIME_WINDOW_ID } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../construction/test-context/runtime-store-partial-fixture'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import { registerBoundPty } from '../../terminal/layout/bind-first-pane.test-fixture'
import { makeRow } from '../../terminal/recovery/terminal-usage-limit.test-fixture'

const WORKSPACE = 'folder:ws'
const TAB = 'tab-1'
const LEAF = '11111111-1111-4111-8111-111111111111'
const AGY = 'pty-agy'

class AgyTerminalTestRuntime extends OrcaRuntimeService {
  pruneDisconnectedPty(ptyId: string): void {
    this.parts.pruning['dropDisconnectedPtyRecord'](ptyId)
  }
}

let folder: string
const createdRuntimes: OrcaRuntimeService[] = []
afterEach(() => {
  for (const runtime of createdRuntimes.splice(0)) {
    runtime.parts.exits.onPtyExit(AGY, 0)
  }
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  vi.restoreAllMocks()
  rmSync(folder, { recursive: true, force: true })
})

function selectHostAccount(accountId: string): void {
  AGY_HOST_SELECTION.note({ selectedAccountId: accountId, accounts: [] })
}

/** One local terminal running agy in conversation `conv` (or one Orca doesn't know, with null);
 *  `events` records stops and relaunches. */
async function runtimeWithAgyTerminal(
  options: {
    settings?: Partial<GlobalSettings>
    connectionId?: string
    isWsl?: boolean
    conversation?: string | null
  } = {},
  size: { cols: number; rows: number } | null = null
) {
  const conversation = options.conversation === undefined ? 'conv' : options.conversation
  folder = mkdtempSync(join(tmpdir(), 'orca-agy-switch-'))
  let session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [WORKSPACE]: [
        {
          id: TAB,
          ptyId: AGY,
          worktreeId: WORKSPACE,
          title: 'agy',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    terminalLayoutsByTabId: {
      [TAB]: {
        root: { type: 'leaf', leafId: LEAF },
        activeLeafId: LEAF,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF]: AGY }
      }
    },
    sleepingAgentSessionsByPaneKey: conversation
      ? {
          [`${TAB}:${LEAF}`]: {
            paneKey: `${TAB}:${LEAF}`,
            tabId: TAB,
            worktreeId: WORKSPACE,
            agent: 'antigravity',
            providerSession: { key: 'conversation_id', id: conversation },
            prompt: '',
            state: 'working',
            capturedAt: 1,
            updatedAt: 1
          }
        }
      : {}
  }
  const workspace = storeFolderWorkspace({ id: 'ws', projectGroupId: 'group', folderPath: folder })
  const store = withDurableRuntimeStore(
    partialRuntimeStore({
      getProjectGroups: () => [],
      getProjects: () => [],
      getFolderWorkspaces: () => [workspace],
      getFolderWorkspace: () => workspace,
      getWorkspaceSession: () => session,
      parts: {
        sessionSnapshots: {
          setWorkspaceSession: (next: WorkspaceSessionState) => {
            session = next
          }
        }
      },
      ...(options.settings
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch reads only its own setting.
          { getSettings: () => options.settings as GlobalSettings }
        : {})
    })
  )
  const runtime = new AgyTerminalTestRuntime(store)
  createdRuntimes.push(runtime)
  const events: string[] = []
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    stopAndWait: async (ptyId: string) => {
      events.push(`stop ${ptyId}`)
      events.push(`exited ${ptyId}`)
      return true
    },
    getForegroundProcess: async () => 'agy',
    confirmForegroundProcess: async () => 'agy',
    getSize: () => size
  })
  // The relaunch itself is the terminal service's; this records what it was asked to start.
  const relaunch: { createRuntimeOwnedMobileSessionTerminal: CreateTerminal } =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the restart reads only these fields of the answer.
    runtime.parts.mobileTerminals as unknown as {
      createRuntimeOwnedMobileSessionTerminal: CreateTerminal
    }
  vi.spyOn(relaunch, 'createRuntimeOwnedMobileSessionTerminal').mockImplementation(
    async (_worktreeId, _active, _origin, launch) => {
      events.push(`launch ${launch.command}`)
      return { tab: { status: 'ready', ptyId: 'pty-agy-next' } }
    }
  )
  const restarts = vi.spyOn(runtime.parts.restarts, 'restartAgentPaneInPlace')
  await runtime.parts.graph.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
  registerBoundPty(
    runtime,
    AGY,
    WORKSPACE,
    options.connectionId ?? null,
    { tabId: TAB, leafId: LEAF },
    options.isWsl
  )
  if (!conversation) {
    // An agy Orca launched, before any hook named its conversation.
    runtime.parts.records.ptysById.get(AGY)!.launchAgent = 'antigravity'
  }
  const sleeping = session.sleepingAgentSessionsByPaneKey!
  return { runtime, events, restarts, sleeping }
}

type CreateTerminal = (
  worktreeId: string,
  active: boolean,
  origin: unknown,
  launch: { command: string }
) => Promise<unknown>

/** A queued restart starts within a few microtasks of the reply; none started by then never will. */
async function settled(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) {
    await Promise.resolve()
  }
}

it('never restarts under Keep', async () => {
  const { runtime, events, restarts } = await runtimeWithAgyTerminal({
    settings: { antigravityAccountSwitchRunningSessions: 'keep' }
  })
  selectHostAccount('next')

  expect(
    await runtime.parts.usageLimits.onAntigravityAccountSwitched({ from: 'prev', to: 'next' })
  ).toEqual({})
  await settled()
  expect({ restarts: restarts.mock.calls.length, events }).toEqual({ restarts: 0, events: [] })
})

function stopAtUsageLimit(runtime: OrcaRuntimeService): void {
  vi.spyOn(runtime.parts.agents, 'getAgentStatusRowsForPane').mockReturnValue([
    makeRow({
      paneKey: `${TAB}:${LEAF}`,
      agentType: 'antigravity',
      providerSession: { key: 'conversation_id', id: 'conv' },
      mainAgent: {
        state: 'done',
        outcome: 'failure',
        stateStartedAt: 1,
        failure: { error: 'error', message: 'Individual quota reached. Resets in 2h30m0s.' }
      }
    })
  ])
}

it.each([
  ['draft-with-background-task', []],
  ['ready-background-task', [`stop ${AGY}`, `exited ${AGY}`]]
])(
  'stops a limited terminal recovery left behind only with no unsent text in its prompt (%s)',
  async (screen, stops) => {
    const { runtime, events, restarts } = await runtimeWithAgyTerminal({}, { cols: 120, rows: 40 })
    runtime.parts.records.ptysById.get(AGY)!.launchAgent = 'antigravity'
    runtime.parts.usageLimits.noteAntigravityTerminalLaunched(AGY, 'prev', 'conv')
    stopAtUsageLimit(runtime)
    const terminal = runtime.parts.usageLimits
      .getAutomaticSwitchRuntime()
      .adapters.get('antigravity')!.terminal!
    const recovery = Promise.withResolvers<void>()
    selectHostAccount('next')
    await runtime.parts.usageLimits.onAntigravityAccountSwitched({
      from: 'prev',
      to: 'next',
      runningSessions: 'restart',
      recoverLimited: { terminal, done: recovery.promise }
    })
    const fixture = join(__dirname, `../../__fixtures__/antigravity-1-4-11-${screen}.txt`)
    runtime.parts.ingestion.onPtyData(AGY, readFileSync(fixture, 'utf8'), 1)
    recovery.resolve()

    await vi.waitFor(() => expect(restarts).toHaveBeenCalledTimes(1))
    await restarts.mock.results[0].value
    expect(events.filter((event) => !event.startsWith('launch'))).toEqual(stops)
  }
)

it.each([
  ['agy', true],
  ['vim', false]
])('uses confirmed foreground %s when the quick read reports bash', async (foreground, inFront) => {
  const { runtime } = await runtimeWithAgyTerminal()
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => 'bash',
    confirmForegroundProcess: async () => foreground
  })
  const moves = runtime.parts.usageLimits.antigravityPaneMoves
  expect(await moves.isInFront(AGY, 'initial')).toBe(inFront)
})

it('excludes a saved agy conversation from the window restart list after suspension', async () => {
  const { runtime } = await runtimeWithAgyTerminal()
  runtime.parts.ptyHost.ptyController!.confirmForegroundProcess = async () => 'bash'
  selectHostAccount('next')
  const reply = await runtime.parts.usageLimits.onAntigravityAccountSwitched({
    from: 'prev',
    to: 'next',
    movesRunningSessions: true
  })
  expect(reply.runningTerminals?.terminals).toEqual([])
})

it('does not stop an agy terminal while its prompt editor is open, warns, and restarts it after close', async () => {
  const { runtime, events, restarts } = await runtimeWithAgyTerminal()
  const emitEvent = vi.spyOn(runtime.parts.events, 'emitClientEvent')
  runtime.parts.ptyHost.ptyController!.listProcesses = async () => [
    { id: AGY, rootProcessId: 100, cwd: '', title: '' }
  ]
  let editorOpen = true
  const rows = () => [
    { pid: 100, ppid: 1, stat: 'S', command: 'zsh' },
    { pid: 200, ppid: 100, stat: 'S', command: 'agy' },
    ...(editorOpen
      ? [{ pid: 300, ppid: 200, stat: 'S', command: 'vim +12 /tmp/antigravity-prompt-123456.txt' }]
      : [])
  ]
  vi.spyOn(windowsProcessTable, 'readWindowsProcessTableFresh').mockImplementation(async () =>
    rows().map((row) => ({ ...row, name: '' }))
  )
  vi.spyOn(processTableSnapshotReader, 'getFreshShellForegroundSnapshot').mockImplementation(
    async () => rows()
  )

  selectHostAccount('b')
  const first = await runtime.parts.usageLimits.onAntigravityAccountSwitched({
    from: 'a',
    to: 'b',
    runningSessions: 'restart'
  })
  await vi.waitFor(() => expect(restarts).toHaveBeenCalledTimes(1))
  expect(await restarts.mock.results[0].value).toEqual({ ok: false, reason: 'unsent_input' })
  expect(first).toEqual({ runningSessions: { restarting: 1, notMoved: 0 } })
  expect(events).toEqual([])
  expect(emitEvent).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'agentHeldForUnsentText',
      agent: 'antigravity',
      worktreeId: WORKSPACE
    })
  )

  editorOpen = false
  selectHostAccount('c')
  const second = await runtime.parts.usageLimits.onAntigravityAccountSwitched({
    from: 'a',
    to: 'c',
    runningSessions: 'restart'
  })
  expect(second).toEqual({ runningSessions: { restarting: 1, notMoved: 0 } })
  await vi.waitFor(() => expect(restarts).toHaveBeenCalledTimes(2))
  await restarts.mock.results[1].value
  expect(events).toEqual([`stop ${AGY}`, `exited ${AGY}`, expect.stringContaining('conv')])
})

it('restarts a saved terminal on the computer login after Ask', async () => {
  const { runtime, events } = await runtimeWithAgyTerminal()
  runtime.parts.usageLimits.noteAntigravityTerminalLaunched(AGY, 'prev', 'conv')
  selectHostAccount('')
  const move = await runtime.parts.usageLimits.onAntigravityAccountSwitched({
    from: 'prev',
    to: null,
    runningSessions: 'ask'
  })
  expect(move.runningSessions?.canRestart).toBe(1)
  expect((await runtime.parts.usageLimits.answerAntigravityAsk(''))?.restarting).toBe(1)
  await vi.waitFor(() => expect(events).toContain(`stop ${AGY}`))
})

it('announces the login actually chosen on private hosts and honors older hosts', async () => {
  const { antigravitySwitchedAccountId } =
    await import('#shared/agent-accounts/antigravity/antigravity-cli-login')
  const state = { selectedAccountId: 'b', signedOutAccountIds: [] }
  expect(antigravitySwitchedAccountId(state, 'a')).toBe('b')
  expect(antigravitySwitchedAccountId({ ...state, selectedAccountId: null }, 'a')).toBeNull()
  expect(antigravitySwitchedAccountId({ selectedAccountId: null }, 'a')).toBe('a')
})
