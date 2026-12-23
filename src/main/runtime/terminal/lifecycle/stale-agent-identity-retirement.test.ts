import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentHookRuntimeDeps } from '../../../agent-hooks/runtime/agent-hook-runtime-deps'
import { AgentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { buildBody, postHookEvent } from '../../../agent-hooks/server/testing/server.test-fixtures'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  createRuntime,
  LAUNCH_TOKEN,
  LEAF_ID,
  PANE_KEY,
  PTY_ID,
  TAB_ID,
  temporaryDirectories,
  WORKTREE_ID
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { bindPaneFirst, registerBoundPty } from '../layout/bind-first-pane.test-fixture'
import {
  recordTerminalLaunchMetadata,
  resolveTerminalLaunchResult
} from '../launch/terminal-launch-result'
import type { LaunchedAgentForeground } from '../wait/launched-agent-foreground'
import { recordForegroundAgent } from './foreground-agent-sightings'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

type Runtime = Awaited<ReturnType<typeof createRuntime>>['runtime']

const NOTE = { launchToken: LAUNCH_TOKEN, launchConfig: { agentArgs: '', agentEnv: {} } }

/** The daemon still names the agent it started, whatever runs there now. */
function reattach(runtime: Runtime, incarnationId: string, launchNote?: typeof NOTE | null): void {
  runtime.registerPty(PTY_ID, WORKTREE_ID, null, {
    tabId: TAB_ID,
    leafId: LEAF_ID,
    incarnationId,
    providerReattachLaunchIdentity: { incarnationId, launchAgent: 'claude' },
    reattach: launchNote === undefined ? {} : { launchNote }
  })
}

/** Each way main asks who is in front of a pane whose agent may have exited. */
const RETIREMENTS: [string, (runtime: Runtime) => void][] = [
  ['a reattach after a main restart, note retired', (runtime) => reattach(runtime, 'new', null)],
  ['a reattach after a main restart, note live', (runtime) => reattach(runtime, 'new', NOTE)],
  ['an exit hook', (runtime) => runtime.observeWorkerAgentExit(PANE_KEY)]
]

describe('an exited agent’s name (#20738)', () => {
  let db: OrchestrationDb
  let runtime: Runtime
  let answers: ((foreground: LaunchedAgentForeground) => void)[]

  const settle = () => new Promise((resolve) => setImmediate(resolve))
  const answer = async (foreground: LaunchedAgentForeground) => {
    answers.shift()!(foreground)
    await settle()
  }

  beforeEach(async () => {
    db = new OrchestrationDb(':memory:')
    answers = []
    ;({ runtime } = await createRuntime(db, { launchAgent: 'claude' }))
    const heldRead = () => new Promise<LaunchedAgentForeground>((resolve) => answers.push(resolve))
    vi.spyOn(runtime, 'readLaunchedAgentForeground').mockImplementation(heldRead)
    vi.spyOn(runtime, 'launchedAgentHostProvesAgent').mockReturnValue(true)
  })

  afterEach(async () => {
    await settle()
    db.close()
    vi.restoreAllMocks()
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  describe.each(RETIREMENTS)('after %s', (_name, retire) => {
    it.each([
      { front: 'shell', name: null },
      { front: 'agent', name: 'claude' },
      { front: 'unknown', name: 'claude' }
    ] as const)('is $name with $front in front', async ({ front, name }) => {
      retire(runtime)
      await answer(front)
      expect(runtime.getPaneTerminalAgent(PTY_ID)).toBe(name)
    })

    it('retires nothing once an agent was typed during the read', async () => {
      const pty = runtime['ptysById'].get(PTY_ID)!
      retire(runtime)
      const { launchAgent } = pty
      recordForegroundAgent(pty, 'codex')
      await answer('shell')
      expect(pty).toMatchObject({ launchAgent, foregroundAgent: 'codex' })
    })
  })

  it('stays gone, and unread, across reattaches once main proved the launch finished', async () => {
    const pty = runtime['ptysById'].get(PTY_ID)!
    runtime['retirePtyAgentLaunchAuthority'](PTY_ID, true)
    reattach(runtime, 'mailbox-incarnation')
    expect(runtime.getPaneTerminalAgent(PTY_ID)).toBeNull()

    recordForegroundAgent(pty, 'codex')
    reattach(runtime, 'mailbox-incarnation')
    recordTerminalLaunchMetadata(
      pty,
      { id: PTY_ID, isReattach: true, launchAgent: 'claude' },
      resolveTerminalLaunchResult({ id: PTY_ID, isReattach: true }, {}),
      undefined
    )
    expect(runtime.getPaneTerminalAgent(PTY_ID)).toBe('codex')
    expect(answers).toHaveLength(0)
  })

  it('outlives an earlier attach’s shell read', async () => {
    reattach(runtime, 'new', NOTE)
    reattach(runtime, 'new', NOTE)
    await answer('shell')
    expect(runtime.getPaneTerminalAgent(PTY_ID)).toBe('claude')
    await answer('agent')
    expect(runtime.getPaneTerminalAgent(PTY_ID)).toBe('claude')
  })

  it('goes with the daemon’s live note when an exit hook overlaps the reattach read', async () => {
    const setLaunchNote = vi.fn()
    runtime['ptyController']!.setLaunchNote = setLaunchNote
    reattach(runtime, 'new', NOTE)
    runtime.observeWorkerAgentExit(PANE_KEY)
    await answer('shell')
    await answer('shell')
    expect(runtime.getPaneTerminalAgent(PTY_ID)).toBeNull()
    expect(setLaunchNote.mock.calls).toEqual([[PTY_ID, { retire: LAUNCH_TOKEN }]])
  })

  it('outlives an older exit read that answers shell after a newer one named the agent', async () => {
    runtime.observeWorkerAgentExit(PANE_KEY)
    runtime.observeWorkerAgentExit(PANE_KEY)
    const [older, newer] = answers.splice(0)
    newer!('agent')
    await settle()
    older!('shell')
    await settle()
    expect(runtime.getPaneTerminalAgent(PTY_ID)).toBe('claude')

    runtime.observeWorkerAgentExit(PANE_KEY)
    await answer('shell')
    expect(runtime.getPaneTerminalAgent(PTY_ID)).toBeNull()
  })

  it('stays while a restart holds the pane', async () => {
    let held = false
    vi.spyOn(runtime['terminalWorkerRestartResume'], 'holdsPane').mockImplementation(() => held)
    runtime.observeWorkerAgentExit(PANE_KEY)
    held = true
    await answer('shell')
    expect(runtime.getPaneTerminalAgent(PTY_ID)).toBe('claude')
  })

  it('goes at a command finish only when the shell is proven and no agent was typed since', async () => {
    const pty = runtime['ptysById'].get(PTY_ID)!
    runtime['retirePtyAgentLaunchAuthority'](PTY_ID, true)
    recordForegroundAgent(pty, 'claude')

    runtime['noteCommandFinished'](PTY_ID, 0)
    recordForegroundAgent(pty, 'claude')
    await answer('shell')
    expect(runtime.getPaneTerminalAgent(PTY_ID)).toBe('claude')

    runtime['noteCommandFinished'](PTY_ID, 0)
    runtime['noteCommandStarted'](PTY_ID)
    await answer('shell')
    expect(runtime.getPaneTerminalAgent(PTY_ID)).toBe('claude')

    runtime['noteCommandFinished'](PTY_ID, 0)
    await answer('shell')
    expect(runtime.getPaneTerminalAgent(PTY_ID)).toBeNull()
  })

  it('stays when a window attaches before the shell has started the launch command', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the controller calls a create makes.
    runtime.setPtyController({
      spawn: async () => {
        bindPaneFirst(runtime, {
          worktreeId: WORKTREE_ID,
          tabId: TAB_ID,
          leafId: LEAF_ID,
          ptyId: PTY_ID
        })
        return { id: PTY_ID, incarnationId: 'fresh' }
      },
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    } as never)
    await runtime.createTerminal(`id:${WORKTREE_ID}`, { command: 'claude --model opus' })
    reattach(runtime, 'fresh', null)
    for (const read of answers.splice(0)) {
      read('shell')
    }
    await settle()
    expect(runtime.getPaneTerminalAgent(PTY_ID)).toBe('claude')
  })

  it('stays when a window-started launch is reattached before its shell has started it', async () => {
    runtime.registerPty(PTY_ID, WORKTREE_ID, null, {
      tabId: TAB_ID,
      leafId: LEAF_ID,
      incarnationId: 'fresh',
      launchedAgent: 'claude',
      freshSpawn: true
    })
    reattach(runtime, 'fresh', null)
    expect(answers).toHaveLength(0)
    expect(runtime.getPaneTerminalAgent(PTY_ID)).toBe('claude')
  })
})

describe('the hook authority of an agent that exited while Orca was down', () => {
  it.each([
    { note: 'retired', launchNote: null },
    { note: 'live', launchNote: NOTE }
  ])('is revoked by a reattach that finds the shell, note $note', async ({ launchNote }) => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-exited-agent-authority-'))
    temporaryDirectories.push(userDataPath)
    const options = { env: 'production', userDataPath }
    const before = new AgentHookServer()
    await before.start(options)
    const tuiPost = {
      ...buildBody({ hook_event_name: 'SessionBusy', sessionID: 'ses-1' }),
      paneKey: PANE_KEY,
      tabId: TAB_ID,
      launchToken: LAUNCH_TOKEN,
      opencodeTui: 1
    }
    await postHookEvent(before, tuiPost, '/hook/opencode')
    before.stop()

    const server = new AgentHookServer()
    await server.start(options)
    const attested = () =>
      server.attestCompatibilityAuthority({
        paneKey: PANE_KEY,
        launchTokenHash: createHash('sha256').update(LAUNCH_TOKEN).digest('hex'),
        connectionId: null,
        terminalProvenance: 'restored'
      })
    try {
      expect(server.getStatusSnapshotForPane(PANE_KEY)).toHaveLength(1)
      expect(attested()).not.toBeNull()

      const deps = agentHookRuntimeDeps(
        server,
        { read: () => ({ kind: 'unobserved' }) },
        () => ({})
      )
      const runtime = new OrcaRuntimeService(partialRuntimeStore({}), undefined, deps)
      vi.spyOn(runtime, 'readLaunchedAgentForeground').mockResolvedValue('shell')
      registerBoundPty(runtime, PTY_ID, WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'survivor',
        providerReattachLaunchIdentity: { incarnationId: 'survivor', launchAgent: 'opencode' },
        reattach: { launchNote }
      })
      await new Promise((resolve) => setImmediate(resolve))
      runtime.emitDaemonPtyTransientFact(PTY_ID, { kind: 'command-finished', exitCode: 0 })
      await new Promise((resolve) => setImmediate(resolve))

      expect(runtime.getPaneTerminalAgent(PTY_ID)).toBeNull()
      expect(attested()).toBeNull()
      expect(server.getStatusSnapshotForPane(PANE_KEY)).toEqual([])
    } finally {
      server.stop()
      vi.restoreAllMocks()
      for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true })
      }
    }
  })
})
