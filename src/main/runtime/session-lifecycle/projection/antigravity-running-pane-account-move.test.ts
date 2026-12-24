import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../construction/test-context/runtime-store-partial-fixture'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import { noteAgyTerminalAuthority } from '../../../antigravity/agy-terminal-authority'
import { registerBoundPty } from '../../terminal/layout/bind-first-pane.test-fixture'
import { makeRow } from '../../terminal/recovery/terminal-usage-limit.test-fixture'

const WORKSPACE = 'folder:ws'
const TAB = 'tab-1'
const LEAF = '11111111-1111-4111-8111-111111111111'
const AGY = 'pty-agy'

class AgyTerminalTestRuntime extends OrcaRuntimeService {
  pruneDisconnectedPty(ptyId: string): void {
    this.dropDisconnectedPtyRecord(ptyId)
  }
}

let folder: string
const createdRuntimes: OrcaRuntimeService[] = []
afterEach(() => {
  for (const runtime of createdRuntimes.splice(0)) {
    runtime.onPtyExit(AGY, 0)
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
      setWorkspaceSession: (next: WorkspaceSessionState) => {
        session = next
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
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    stopAndWait: async (ptyId: string) => {
      events.push(`stop ${ptyId}`)
      events.push(`exited ${ptyId}`)
      return true
    },
    getForegroundProcess: async () => 'agy',
    getSize: () => size
  })
  // The relaunch itself is the terminal service's; this records what it was asked to start.
  const relaunch: { createRuntimeOwnedMobileSessionTerminal: CreateTerminal } =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the protected method exists on every runtime; the spy replaces it.
    runtime as unknown as { createRuntimeOwnedMobileSessionTerminal: CreateTerminal }
  vi.spyOn(relaunch, 'createRuntimeOwnedMobileSessionTerminal').mockImplementation(
    async (_worktreeId, _active, _origin, launch) => {
      events.push(`launch ${launch.command}`)
      return { tab: { status: 'ready', ptyId: 'pty-agy-next' } }
    }
  )
  const restarts = vi.spyOn(runtime, 'restartAgentPaneInPlace')
  await runtime.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the PTY record map is the runtime's own; only its launch agent is set.
    const records = runtime as unknown as { ptysById: Map<string, { launchAgent: string }> }
    records.ptysById.get(AGY)!.launchAgent = 'antigravity'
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

it('restarts agy in place on the new account: stop, wait for exit, relaunch the conversation', async () => {
  const { runtime, events, restarts } = await runtimeWithAgyTerminal({
    settings: { antigravityAccountSwitchRunningSessions: 'restart' }
  })
  selectHostAccount('next')

  const reply = await runtime.onAntigravityAccountSwitched({ from: 'prev', to: 'next' })

  expect(reply).toEqual({ runningSessions: { restarting: 1, notMoved: 0 } })
  await vi.waitFor(() => expect(events).toHaveLength(3))
  expect(events).toEqual([`stop ${AGY}`, `exited ${AGY}`, "launch agy '--conversation' 'conv'"])
  expect(restarts).toHaveBeenCalledTimes(1)
})

it('never restarts under Keep', async () => {
  const { runtime, events, restarts } = await runtimeWithAgyTerminal({
    settings: { antigravityAccountSwitchRunningSessions: 'keep' }
  })
  selectHostAccount('next')

  expect(await runtime.onAntigravityAccountSwitched({ from: 'prev', to: 'next' })).toEqual({})
  await settled()
  expect({ restarts: restarts.mock.calls.length, events }).toEqual({ restarts: 0, events: [] })
})

it('uses existing foreground identity for an automatic switch even when the preference is Restart', async () => {
  const { runtime, restarts } = await runtimeWithAgyTerminal({
    settings: { antigravityAccountSwitchRunningSessions: 'restart' },
    conversation: null
  })
  runtime.attachWindow(1)
  const accountSelectedElsewhere = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch calls only this notice.
  runtime.setNotifier({ accountSelectedElsewhere } as never)
  const confirmForegroundProcess = vi.fn(async () => 'agy')
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => 'node',
    confirmForegroundProcess
  })
  selectHostAccount('next')
  await runtime.onAntigravityAccountSwitched({ from: 'prev', to: 'next', keepRunning: true })
  expect(confirmForegroundProcess).not.toHaveBeenCalled()
  expect(restarts).not.toHaveBeenCalled()
  expect(accountSelectedElsewhere).toHaveBeenCalledWith(
    'antigravity',
    expect.objectContaining({
      keepRunning: true,
      terminals: [{ ptyId: AGY, accountId: 'prev' }]
    })
  )
})

it('leaves a windowless host’s terminals under Ask until the switching client answers', async () => {
  const { runtime, events, restarts } = await runtimeWithAgyTerminal()
  selectHostAccount('next')

  const reply = await runtime.onAntigravityAccountSwitched({ from: 'prev', to: 'next' })
  await settled()
  expect({ reply, events, restarts: restarts.mock.calls.length }).toEqual({
    reply: { runningSessions: { restarting: 0, notMoved: 1, canRestart: 1 } },
    events: [],
    restarts: 0
  })

  expect(await runtime.answerAntigravityAsk('next')).toEqual({ restarting: 1, notMoved: 0 })
  await vi.waitFor(() => expect(events[0]).toBe(`stop ${AGY}`))
})

it('lets the switching client’s choice override the host’s setting', async () => {
  const { runtime, events, restarts } = await runtimeWithAgyTerminal({
    settings: { antigravityAccountSwitchRunningSessions: 'restart' }
  })
  selectHostAccount('next')

  expect(
    await runtime.onAntigravityAccountSwitched({
      from: 'prev',
      to: 'next',
      runningSessions: 'keep'
    })
  ).toEqual({})
  await settled()
  expect({ restarts: restarts.mock.calls.length, events }).toEqual({ restarts: 0, events: [] })
})

it('hands a CLI switch on a desktop host to its window, which restarts its own terminals', async () => {
  const { runtime, events, restarts } = await runtimeWithAgyTerminal({
    settings: { antigravityAccountSwitchRunningSessions: 'restart' }
  })
  runtime.attachWindow(1)
  const accountSelectedElsewhere = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch calls only this notice.
  runtime.setNotifier({ accountSelectedElsewhere } as never)
  selectHostAccount('next')

  expect(await runtime.onAntigravityAccountSwitched({ from: 'prev', to: 'next' })).toEqual({})
  await settled()
  const restarted = restarts.mock.calls.length
  expect({ calls: accountSelectedElsewhere.mock.calls, events, restarted }).toEqual({
    calls: [
      [
        'antigravity',
        {
          previousAccountId: 'prev',
          accountId: 'next',
          terminals: [{ ptyId: AGY, accountId: 'prev' }],
          accountEmails: {}
        }
      ]
    ],
    events: [],
    restarted: 0
  })
})

/** What a switch made in the window lists for it: the host's agy terminals off the new account. */
async function listedForWindow(
  runtime: OrcaRuntimeService,
  from: string,
  to: string
): Promise<unknown> {
  selectHostAccount(to)
  const reply = await runtime.onAntigravityAccountSwitched({ from, to, movesRunningSessions: true })
  return reply.runningTerminals?.terminals
}

it.each([
  ['an SSH terminal', { connectionId: 'ssh-1' }],
  ['a WSL terminal', { isWsl: true }]
])('skips %s, which keeps its own agy login', async (_case, terminal) => {
  const { runtime } = await runtimeWithAgyTerminal(terminal)
  expect(await listedForWindow(runtime, 'prev', 'next')).toEqual([])
})

it('lists a kept terminal on the account it runs on, so switching back moves nothing', async () => {
  const { runtime } = await runtimeWithAgyTerminal()
  expect(await listedForWindow(runtime, 'prev', 'next')).toEqual([
    { ptyId: AGY, accountId: 'prev' }
  ])
  expect(await listedForWindow(runtime, 'next', 'third')).toEqual([
    { ptyId: AGY, accountId: 'prev' }
  ])
  expect(await listedForWindow(runtime, 'third', 'prev')).toEqual([])
})

it('lists agy started again in a kept terminal on the account selected as it started', async () => {
  const { runtime, sleeping } = await runtimeWithAgyTerminal()
  expect(await listedForWindow(runtime, 'prev', 'next')).toEqual([
    { ptyId: AGY, accountId: 'prev' }
  ])

  // The user quit agy and ran it again: its hooks name a new conversation.
  sleeping[`${TAB}:${LEAF}`]!.providerSession = { key: 'conversation_id', id: 'conv-2' }

  expect(await listedForWindow(runtime, 'next', 'third')).toEqual([
    { ptyId: AGY, accountId: 'next' }
  ])
})

it('restarts agy with no known conversation by starting a new one, and says so', async () => {
  const { runtime, events } = await runtimeWithAgyTerminal({
    conversation: null,
    settings: { antigravityAccountSwitchRunningSessions: 'restart' }
  })
  selectHostAccount('next')

  expect(await runtime.onAntigravityAccountSwitched({ from: 'prev', to: 'next' })).toEqual({
    runningSessions: { restarting: 1, notMoved: 0, fresh: 1 }
  })
  await vi.waitFor(() => expect(events).toHaveLength(3))
  // A new agy, launched as Orca launches one by default.
  expect(events).toEqual([
    `stop ${AGY}`,
    `exited ${AGY}`,
    "launch agy '--dangerously-skip-permissions'"
  ])
})

it('moves, by the window’s rule, the terminals its window shows no pane for', async () => {
  const { runtime, events } = await runtimeWithAgyTerminal()
  runtime.attachWindow(1)
  expect(await listedForWindow(runtime, 'prev', 'next')).toEqual([
    { ptyId: AGY, accountId: 'prev' }
  ])

  expect(
    await runtime.moveUnheldAntigravityTerminals({
      previousAccountId: 'prev',
      accountId: 'next',
      ptyIds: [AGY],
      runningSessions: 'restart'
    })
  ).toEqual({ restarting: 1, notMoved: 0 })
  await vi.waitFor(() => expect(events[0]).toBe(`stop ${AGY}`))
})

it('never lists a terminal whose agy reads another credential authority’s login', async () => {
  const { runtime } = await runtimeWithAgyTerminal()
  // Spawned without the host's HOME: agy there reads a login no saved account names.
  noteAgyTerminalAuthority(`${TAB}:${LEAF}`, {}, ['HOME'])
  try {
    expect(await listedForWindow(runtime, 'prev', 'next')).toEqual([])
  } finally {
    noteAgyTerminalAuthority(`${TAB}:${LEAF}`, process.env)
  }
})

it('signals old logins gone when a kept old-account PTY exits so the selected login can be restored', async () => {
  const { runtime } = await runtimeWithAgyTerminal()
  const gone = vi.fn()
  const unsubscribe = AGY_HOST_SELECTION.onOldLoginsGone(gone)
  try {
    expect(await listedForWindow(runtime, 'prev', 'next')).toEqual([
      { ptyId: AGY, accountId: 'prev' }
    ])
    expect(gone).not.toHaveBeenCalled()
    runtime.onPtyExit(AGY, 0)
    expect(gone).toHaveBeenCalledTimes(1)
  } finally {
    unsubscribe()
  }
})

it('restarts terminals previously noted on a removed account during drift recovery without disturbing kept saved-account terminals', async () => {
  const { runtime, events } = await runtimeWithAgyTerminal({
    settings: { antigravityAccountSwitchRunningSessions: 'restart' }
  })
  const gone = vi.fn()
  const unsubscribe = AGY_HOST_SELECTION.onOldLoginsGone(gone)
  try {
    AGY_HOST_SELECTION.note({
      selectedAccountId: 'b',
      accounts: [
        { id: 'a', email: 'a@example.com' },
        { id: 'b', email: 'b@example.com' },
        { id: 'c', email: 'c@example.com' }
      ]
    })
    // Terminal was noted on account 'a' during an earlier switch to 'b' under Keep.
    expect(
      await runtime.onAntigravityAccountSwitched({ from: 'a', to: 'b', runningSessions: 'keep' })
    ).toEqual({})

    // Removing 'a' from the vault keeps the existing process tracking disposer intact (no premature onOldLoginsGone).
    AGY_HOST_SELECTION.note({
      selectedAccountId: 'b',
      accounts: [
        { id: 'b', email: 'b@example.com' },
        { id: 'c', email: 'c@example.com' }
      ]
    })
    expect(gone).not.toHaveBeenCalled()

    // Window listing maps removed-account terminals to accountId: null so renderer matches previousAccountId: null.
    const listed = await runtime.onAntigravityAccountSwitched({
      from: null,
      to: 'b',
      movesRunningSessions: true
    })
    expect(listed.runningTerminals).toMatchObject({
      previousAccountId: null,
      accountId: 'b',
      terminals: [{ ptyId: AGY, accountId: null }]
    })

    // Headless drift recovery under Restart moves the removed-account terminal.
    const moved = await runtime.onAntigravityAccountSwitched({ from: null, to: 'b' })
    expect(moved).toEqual({ runningSessions: { restarting: 1, notMoved: 0 } })
    await vi.waitFor(() => expect(events).toHaveLength(3))
    expect(events[0]).toBe(`stop ${AGY}`)
  } finally {
    unsubscribe()
  }
})

it('spares a terminal deliberately kept on another still-saved account during unsaved drift recovery', async () => {
  const { runtime, events, restarts } = await runtimeWithAgyTerminal({
    settings: { antigravityAccountSwitchRunningSessions: 'restart' }
  })
  AGY_HOST_SELECTION.note({
    selectedAccountId: 'b',
    accounts: [
      { id: 'b', email: 'b@example.com' },
      { id: 'c', email: 'c@example.com' }
    ]
  })
  await runtime.onAntigravityAccountSwitched({ from: 'c', to: 'b', runningSessions: 'keep' })

  const listed = await runtime.onAntigravityAccountSwitched({
    from: null,
    to: 'b',
    movesRunningSessions: true
  })
  expect(listed.runningTerminals?.terminals).toEqual([{ ptyId: AGY, accountId: 'c' }])
  expect(await runtime.onAntigravityAccountSwitched({ from: null, to: 'b' })).toEqual({})
  await settled()
  expect({ restarts: restarts.mock.calls.length, events }).toEqual({ restarts: 0, events: [] })
})

it('does not mislabel an unnoted healthy B terminal as A during a same-selection repair from saved A', async () => {
  const { runtime, events, restarts } = await runtimeWithAgyTerminal({
    settings: { antigravityAccountSwitchRunningSessions: 'restart' }
  })
  AGY_HOST_SELECTION.note({
    selectedAccountId: 'b',
    accounts: [
      { id: 'a', email: 'a@example.com' },
      { id: 'b', email: 'b@example.com' }
    ]
  })
  const listed = await runtime.onAntigravityAccountSwitched({
    from: 'a',
    to: 'b',
    repair: true,
    movesRunningSessions: true
  })
  expect(listed.runningTerminals?.terminals).toEqual([])
  expect(await runtime.onAntigravityAccountSwitched({ from: 'a', to: 'b', repair: true })).toEqual(
    {}
  )
  await settled()
  expect({ restarts: restarts.mock.calls.length, events }).toEqual({ restarts: 0, events: [] })
})

it('releases noteAntigravityTerminalLaunched tracker when a disconnected PTY is pruned without onPtyExit', async () => {
  const { runtime } = await runtimeWithAgyTerminal()
  const gone = vi.fn()
  const unsubscribe = AGY_HOST_SELECTION.onOldLoginsGone(gone)
  try {
    AGY_HOST_SELECTION.note({ selectedAccountId: 'a', accounts: [] })
    runtime.noteAntigravityTerminalLaunched(AGY, 'a', null)
    AGY_HOST_SELECTION.note({ selectedAccountId: 'b', accounts: [] })
    runtime.pruneDisconnectedPty(AGY)
    expect(gone).toHaveBeenCalledTimes(1)
  } finally {
    unsubscribe()
  }
})

function stopAtUsageLimit(runtime: OrcaRuntimeService): void {
  vi.spyOn(runtime, 'getAgentStatusRowsForPane').mockReturnValue([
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
  ['restart', 'recovery', 1],
  ['restart', 'no recovery', 1],
  ['keep', 'recovery', 0]
] as const)(
  'restarts a limited terminal recovery left behind, unless a later switch chose otherwise (%s, %s)',
  async (later, laterRecovery, launches) => {
    const { runtime, events, restarts } = await runtimeWithAgyTerminal()
    runtime.noteAntigravityTerminalLaunched(AGY, 'prev', 'conv')
    stopAtUsageLimit(runtime)
    const terminal = runtime.getAutomaticSwitchRuntime().adapters.get('antigravity')!.terminal!
    const recovery = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    const pick = (from: string, to: string, runningSessions: 'restart' | 'keep', done: number) => {
      selectHostAccount(to)
      return runtime.onAntigravityAccountSwitched({
        from,
        to,
        runningSessions,
        ...(done === 0 || laterRecovery === 'recovery'
          ? { recoverLimited: { terminal, done: recovery[done].promise } }
          : {})
      })
    }
    const moved = { runningSessions: { restarting: 1, notMoved: 0 } }

    expect(await pick('prev', 'next', 'restart', 0)).toEqual(moved)
    expect(await pick('next', 'last', later, 1)).toEqual(later === 'restart' ? moved : {})
    recovery[0].resolve()
    await new Promise(setImmediate)
    expect(restarts).toHaveBeenCalledTimes(laterRecovery === 'recovery' ? 0 : 1)
    recovery[1].resolve()
    await new Promise(setImmediate)
    expect(restarts).toHaveBeenCalledTimes(launches)
    await vi.waitFor(() =>
      expect(events.filter((event) => event.startsWith('launch'))).toHaveLength(launches)
    )
  }
)

it.each([
  ['draft-with-background-task', []],
  ['ready-background-task', [`stop ${AGY}`, `exited ${AGY}`]]
])(
  'stops a limited terminal recovery left behind only with no unsent text in its prompt (%s)',
  async (screen, stops) => {
    const { runtime, events, restarts } = await runtimeWithAgyTerminal({}, { cols: 120, rows: 40 })
    runtime['ptysById'].get(AGY)!.launchAgent = 'antigravity'
    runtime.noteAntigravityTerminalLaunched(AGY, 'prev', 'conv')
    stopAtUsageLimit(runtime)
    const terminal = runtime.getAutomaticSwitchRuntime().adapters.get('antigravity')!.terminal!
    const recovery = Promise.withResolvers<void>()
    selectHostAccount('next')
    await runtime.onAntigravityAccountSwitched({
      from: 'prev',
      to: 'next',
      runningSessions: 'restart',
      recoverLimited: { terminal, done: recovery.promise }
    })
    const fixture = join(__dirname, `../../__fixtures__/antigravity-1-4-11-${screen}.txt`)
    runtime.onPtyData(AGY, readFileSync(fixture, 'utf8'), 1)
    recovery.resolve()

    await vi.waitFor(() => expect(restarts).toHaveBeenCalledTimes(1))
    await restarts.mock.results[0].value
    expect(events.filter((event) => !event.startsWith('launch'))).toEqual(stops)
  }
)
