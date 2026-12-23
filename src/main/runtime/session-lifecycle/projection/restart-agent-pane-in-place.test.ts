import { makePty } from '../../terminal/recovery/terminal-usage-limit.test-fixture'
import type { OwnedMobileTerminalCreateOptions } from '../../terminal/launch/mobile-terminal-create'
import { AutomaticPaneMover } from './automatic-pane-move'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  type PartialRuntimeStore,
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../construction/test-context/runtime-store-partial-fixture'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import {
  committingSpawn,
  registerBoundPty
} from '../../terminal/layout/bind-first-pane.test-fixture'

const WORKSPACE = 'folder:ws'
const TAB = 'tab-1'
const LEAF = '11111111-1111-4111-8111-111111111111'
const RUNNING = 'pty-relaunched'
const BEFORE = 'pty-before-relaunch'
const savedTab: TerminalTab = {
  id: TAB,
  ptyId: BEFORE,
  worktreeId: WORKSPACE,
  title: 'Terminal',
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
}

let folder: string
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(folder, { recursive: true, force: true })
})

const providerSession: AgentProviderSessionMetadata = {
  key: 'session_id',
  id: 'conversation',
  transcriptPath: '/home/user/.claude/projects/ws/conversation.jsonl'
}

function savedLayout(savedPtyId: string, savedTabs: TerminalTab[]): WorkspaceSessionState {
  return {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [WORKSPACE]: savedTabs },
    terminalLayoutsByTabId: {
      [TAB]: {
        root: { type: 'leaf', leafId: LEAF },
        activeLeafId: LEAF,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF]: savedPtyId }
      }
    },
    sleepingAgentSessionsByPaneKey: {
      [`${TAB}:${LEAF}`]: {
        paneKey: `${TAB}:${LEAF}`,
        tabId: TAB,
        worktreeId: WORKSPACE,
        agent: 'claude',
        providerSession,
        prompt: '',
        state: 'working',
        capturedAt: 1,
        updatedAt: 1
      }
    }
  }
}

/** The agent's terminal starts bound to its pane, then the saved layout changes under it. */
function runtimeWithSavedLayout(savedPtyId: string, savedTabs: TerminalTab[]) {
  folder = mkdtempSync(join(tmpdir(), 'orca-restart-in-place-'))
  let session = savedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
  const workspace = storeFolderWorkspace({
    id: 'ws',
    projectGroupId: 'group',
    folderPath: folder
  })
  const store = withDurableRuntimeStore(
    partialRuntimeStore({
      getFolderWorkspaces: () => [workspace],
      getFolderWorkspace: () => workspace,
      getWorkspaceSession: () => session,
      setWorkspaceSession: (next: WorkspaceSessionState) => {
        session = next
      }
    })
  )
  const runtime = new OrcaRuntimeService(store)
  const stopped: string[] = []
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    stopAndWait: async (ptyId: string) => {
      stopped.push(ptyId)
      return true
    },
    getForegroundProcess: async () => 'claude'
  })
  registerBoundPty(runtime, RUNNING, WORKSPACE, null, { tabId: TAB, leafId: LEAF })
  session = savedLayout(savedPtyId, savedTabs)
  return { runtime, stopped, store }
}

const savedLayoutsThatRefuse = [
  ['gives its pane to another terminal', BEFORE, [savedTab]],
  ['no longer has its tab', RUNNING, []]
] satisfies [string, string, TerminalTab[]][]

it.each(savedLayoutsThatRefuse)(
  'keeps the agent terminal running when the saved layout %s',
  async (_case, savedPtyId, savedTabs) => {
    const { runtime, stopped } = runtimeWithSavedLayout(savedPtyId, savedTabs)

    const result = await runtime.restartAgentPaneInPlace(RUNNING, {
      agent: 'claude',
      providerSession
    })

    expect({ result, stopped }).toEqual({
      result: { ok: false, reason: 'not_local' },
      stopped: []
    })
  }
)

const codexRestartSpec = {
  agent: 'codex' as const,
  providerSession: {
    key: 'session_id' as const,
    id: '019b-codex-thread',
    transcriptPath: '/home/user/.codex/sessions/2026/12/08/rollout-019b-codex-thread.jsonl'
  },
  useSelectedAccount: true as const
}

const windowsCodexRestartSpec = {
  ...codexRestartSpec,
  providerSession: {
    ...codexRestartSpec.providerSession,
    transcriptPath:
      'C:\\Users\\user\\.codex\\sessions\\2026\\12\\08\\rollout-019b-codex-thread.jsonl'
  }
}

it('refuses before stopping a Windows pane whose Codex chat was recorded in Linux', async () => {
  const { runtime, stopped } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
  const prepareCodexAccountRestart = vi.fn(async () => {
    throw new Error('unreachable')
  })
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    stopAndWait: async (ptyId: string) => {
      stopped.push(ptyId)
      return true
    },
    prepareCodexAccountRestart,
    getForegroundProcess: async () => 'codex'
  })
  const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  try {
    const result = await runtime.restartAgentPaneInPlace(RUNNING, codexRestartSpec)
    expect(prepareCodexAccountRestart).not.toHaveBeenCalled()
    expect({ result, stopped }).toEqual({
      result: { ok: false, reason: 'no_resume_command' },
      stopped: []
    })
  } finally {
    platformSpy.mockRestore()
  }
})

it('refuses before stopping when Windows Codex account-restart preparation refuses', async () => {
  const { runtime, stopped } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
  const prepareCodexAccountRestart = vi.fn(async () => {
    throw new Error('codex_windows_shared_history_restart_unavailable:kept')
  })
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    stopAndWait: async (ptyId: string) => {
      stopped.push(ptyId)
      return true
    },
    prepareCodexAccountRestart,
    getForegroundProcess: async () => 'codex'
  })
  const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  try {
    const result = await runtime.restartAgentPaneInPlace(RUNNING, windowsCodexRestartSpec)
    expect(prepareCodexAccountRestart).toHaveBeenCalledTimes(1)
    expect({ result, stopped }).toEqual({ result: { ok: false, reason: 'busy' }, stopped: [] })
  } finally {
    platformSpy.mockRestore()
  }
})

it('reports stop_failed when stopAndWait fails inside Codex account-restart prep, and create_failed on post-stop throw', async () => {
  const { runtime: rt1 } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
  rt1.setPtyController({
    write: () => true,
    kill: () => true,
    stopAndWait: async () => false,
    prepareCodexAccountRestart: async ({ stop }) => {
      await stop()
      return { release: () => {} }
    },
    getForegroundProcess: async () => 'codex'
  })
  expect(await rt1.restartAgentPaneInPlace(RUNNING, codexRestartSpec)).toEqual({
    ok: false,
    reason: 'stop_failed'
  })

  const { runtime: rt2 } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
  rt2.setPtyController({
    write: () => true,
    kill: () => true,
    stopAndWait: async () => true,
    prepareCodexAccountRestart: async ({ stop }) => {
      await stop()
      throw new Error('post_stop_prep_failed')
    },
    getForegroundProcess: async () => 'codex'
  })
  expect(await rt2.restartAgentPaneInPlace(RUNNING, codexRestartSpec)).toEqual({
    ok: false,
    reason: 'create_failed'
  })
})

it('releases pane-create claim when stopAndWait throws without Codex account prep', async () => {
  const { runtime } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
  const released = vi.fn()
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    claimStablePaneCreate: () => released,
    stopAndWait: async () => {
      throw new Error('daemon_stop_boom')
    },
    getForegroundProcess: async () => 'claude'
  })
  expect(
    await runtime.restartAgentPaneInPlace(RUNNING, { agent: 'claude', providerSession })
  ).toEqual({
    ok: false,
    reason: 'stop_failed'
  })
  expect(released).toHaveBeenCalledTimes(1)
})

it('passes the old pane buffer as historySeed and stops without keepHistory', async () => {
  vi.useFakeTimers()
  const selection = { host: 'b', wsl: { Ubuntu: 'a' } }
  const patch = { activeClaudeManagedAccountIdsByRuntime: selection }
  const settings = { ...getDefaultSettings(tmpdir()), ...patch }
  const subscribe = vi.fn<NonNullable<PartialRuntimeStore['onSettingsChanged']>>(() => () => {})
  const { runtime, store } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
  Object.assign(store, { getSettings: () => settings, onSettingsChanged: subscribe })
  const stopAndWait = vi.fn(async () => true)
  const spawnCalls: unknown[] = []
  const write = vi.fn(() => true)
  runtime.setPtyController({
    write,
    kill: () => true,
    stopAndWait,
    serializeProviderBuffer: async () => ({
      data: 'PRIOR-OUTPUT-MARKER\r\n',
      cols: 80,
      rows: 24,
      seq: 1,
      source: 'headless' as const
    }),
    spawn: async (opts) => {
      spawnCalls.push(opts)
      return { id: 'pty-replacement' }
    },
    getForegroundProcess: async () => 'claude'
  })
  const ready = Promise.withResolvers<OwnedMobileTerminalCreateOptions>()
  const created = Promise.withResolvers<void>()
  const createSpy = vi.fn(
    async (...[, , , opts]: [unknown, unknown, unknown, OwnedMobileTerminalCreateOptions]) => {
      ready.resolve(opts)
      await created.promise
      registerBoundPty(runtime, 'pty-replacement', WORKSPACE, null, { tabId: TAB, leafId: LEAF })
      return { tab: { status: 'ready', ptyId: 'pty-replacement' } }
    }
  )
  Object.defineProperty(runtime, 'createRuntimeOwnedMobileSessionTerminal', {
    value: createSpy,
    configurable: true
  })

  const restart = vi.spyOn(runtime, 'restartAgentPaneInPlace')
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    continuesAfterUsageLimit: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: runtime.restartAgentPaneInPlace.bind(runtime)
  })
  const pane = {
    agent: 'claude' as const,
    paneKey: `${TAB}:${LEAF}`,
    session: providerSession,
    pty: makePty(RUNNING)
  }
  const publish = () => subscribe.mock.calls.forEach(([notify]) => notify(patch, settings))
  const noteRestarted = vi.fn()
  const moved = mover.movePane(
    'claude',
    {
      agents: ['claude'],
      resumes: true,
      panes: async () => [pane],
      paneAccount: () => 'a',
      hostAccount: () => selection.host,
      accountRevision: runtime.getAutomaticSwitchRuntime().adapters.get('claude')!.terminal!
        .accountRevision,
      noteRestarted
    },
    pane,
    { deadline: Date.now() + 50 }
  )
  const { onPtySpawnDispatched: dispatch, startupFollowup: followup } = await ready.promise
  selection.wsl.Ubuntu = 'c'
  publish()
  expect(dispatch).not.toThrow()
  await vi.advanceTimersByTimeAsync(51)
  expect(await moved).toEqual({ moved: false, reason: 'timeout' })
  registerBoundPty(runtime, 'challenger', WORKSPACE, null, { tabId: TAB, leafId: LEAF })
  expect(
    await runtime.restartAgentPaneInPlace('challenger', { agent: pane.agent, providerSession })
  ).toEqual({ ok: false, reason: 'busy' })
  vi.spyOn(runtime, 'launchedAgentHostProvesAgent').mockReturnValue(false)
  vi.spyOn(runtime, 'launchedAgentHostProvesShellAlone').mockReturnValue(false)
  runtime.registerPreAllocatedHandleForPty('challenger', 'challenger-handle')
  expect(await runtime.deliverStartupFollowup('challenger-handle', followup!, followup)).toBe(false)
  expect(write).not.toHaveBeenCalled()
  for (const selected of ['c', 'b']) {
    selection.host = selected
    publish()
  }
  expect(dispatch).toThrow('pane_restart_account_changed')
  selection.host = 'c'
  created.resolve()
  expect(await restart.mock.results[0].value).toMatchObject({ ok: true, ptyId: 'pty-replacement' })
  expect(noteRestarted).toHaveBeenCalledWith('pty-replacement', undefined, expect.anything())
  expect(stopAndWait).toHaveBeenCalledTimes(1)
  expect(stopAndWait).toHaveBeenCalledWith(RUNNING)
  expect(createSpy).toHaveBeenCalledTimes(1)
  expect(createSpy.mock.calls[0][3].historySeed).toMatchObject({
    data: 'PRIOR-OUTPUT-MARKER\r\n',
    cols: 80,
    rows: 24
  })
  expect(spawnCalls).toHaveLength(0)
})

it('refuses busy after 5 s when the buffer snapshot stalls without stopping or claiming create', async () => {
  vi.useFakeTimers()
  try {
    const { runtime } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
    const stopAndWait = vi.fn(async () => true)
    const claimStablePaneCreate = vi.fn(() => () => {})
    const snapshotStarted = Promise.withResolvers<void>()
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      stopAndWait,
      claimStablePaneCreate,
      serializeProviderBuffer: () => {
        snapshotStarted.resolve()
        return new Promise(() => {})
      },
      getForegroundProcess: async () => 'claude'
    })

    const pending = runtime.restartAgentPaneInPlace(RUNNING, {
      agent: 'claude',
      providerSession
    })
    await snapshotStarted.promise
    await vi.advanceTimersByTimeAsync(5_000)
    const result = await pending

    expect(result).toEqual({ ok: false, reason: 'busy' })
    expect(stopAndWait).not.toHaveBeenCalled()
    expect(claimStablePaneCreate).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

const pane = { worktreeId: WORKSPACE, tabId: TAB, leafId: LEAF }

it.each(['claude', 'antigravity', 'fresh'] as const)(
  'rechecks a manual %s restart after the opening binds',
  async (agent) => {
    const { runtime } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
    const opening = Promise.withResolvers<string>()
    const started = runtime['startPaneWith'](
      pane,
      () => opening.promise,
      (id) => id
    )
    runtime['claudePaneStillMoves'] = async () => true
    runtime['agyTerminalStillMoves'] = async () => true
    runtime['accounts'].getClaudeAccountsSnapshot = () => ({
      activeAccountId: null,
      accounts: []
    })
    runtime['resolveMobileSessionResumeCommand'] = () => ({
      command: 'resume',
      resumeProviderSession: providerSession
    })
    const stops: string[] = []
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => agent,
      stopAndWait: async (id) => {
        stops.push(id)
        await runtime.onPtyExit(id, 0, undefined, {
          providerExitObserved: true,
          hostExitConfirmed: true
        })
        return true
      },
      spawn: committingSpawn(runtime, async () => ({ id: 'replacement' }))
    })
    const move =
      agent === 'claude'
        ? runtime['restartClaudePaneOnSelectedAccount'](
            runtime['ptysById'].get(RUNNING)!,
            `${TAB}:${LEAF}`,
            providerSession
          )
        : agent === 'antigravity'
          ? runtime['restartAgyTerminal'](RUNNING, providerSession)
          : runtime.restartAgentPaneInPlace(RUNNING, { agent: 'claude', providerSession: null })
    runtime.registerPty(RUNNING, WORKSPACE, null, {
      tabId: TAB,
      leafId: LEAF,
      incarnationId: 'inc-1'
    })
    opening.resolve(RUNNING)
    await started
    await move
    expect(stops).toEqual([RUNNING])
    expect((await runtime.settledPaneForAttach(pane)).ptyId).toBe('replacement')
  }
)

it('keeps the live pane attachable and accepts Restart during account checks', async () => {
  const { runtime } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
  const checking = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<boolean>()
  const move = runtime.restartAgentPaneInPlace(
    RUNNING,
    { agent: 'claude', providerSession },
    () => {
      checking.resolve()
      return gate.promise
    }
  )
  await checking.promise
  try {
    const paneKey = `${TAB}:${LEAF}`
    expect(runtime['paneStartStatuses'].peek(paneKey)).toBeNull()
    expect((await runtime.settledPaneForAttach(pane)).ptyId).toBe(RUNNING)
    const command = { type: 'restartPane' as const, workspace: WORKSPACE, tabId: TAB, paneKey }
    expect(runtime['layoutCommandRun'](command)?.stopBeforeWrite?.([RUNNING])).toBe(true)
  } finally {
    gate.resolve(false)
    await move
  }
})

it('allows Restart and retires a stopped binding while a normal opening settles', async () => {
  const { runtime } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
  const opening = Promise.withResolvers<string>()
  const started = runtime['startPaneWith'](
    pane,
    () => opening.promise,
    (id) => id
  )
  const paneKey = `${TAB}:${LEAF}`
  const target = { workspace: WORKSPACE, tabId: TAB, paneKey }
  try {
    const restart = runtime['layoutCommandRun']({ type: 'restartPane', ...target })
    expect(restart?.stopBeforeWrite?.([RUNNING])).toBe(true)
    runtime.markPtyStopRequested(RUNNING)
    const wake = runtime['layoutCommandRun']({ type: 'startPane', ...target })
    expect(wake?.live?.retiresBinding?.(paneKey, RUNNING)).toBe(true)
  } finally {
    opening.resolve(RUNNING)
    await started
  }
})

it.each(['bound', 'failed', 'sleep', 'slept'])(
  'shares one replacement with concurrent opens (%s)',
  async (outcome) => {
    const succeeds = outcome !== 'failed'
    const { runtime } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
    if (outcome === 'sleep' || outcome === 'slept') {
      const create = runtime['createRuntimeOwnedMobileSessionTerminal'].bind(runtime)
      runtime['createRuntimeOwnedMobileSessionTerminal'] = async (...args) => {
        const result = await create(...args)
        runtime.markPtyStopRequested('replacement')
        if (outcome === 'slept') {
          await runtime.onPtyExit('replacement', 0, undefined, { hostExitConfirmed: true })
        }
        return result
      }
    }
    const spawns: (string | undefined)[] = []
    const opens: ReturnType<typeof runtime.ensureRestoredPaneStarted>[] = []
    const views: ReturnType<typeof runtime.settledPaneForAttach>[] = []
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => 'claude',
      stopAndWait: async (id) => {
        runtime.markPtyStopRequested(id)
        await runtime.onPtyExit(id, 0, undefined, {
          providerExitObserved: true,
          hostExitConfirmed: true
        })
        opens.push(
          runtime.ensureRestoredPaneStarted(pane, { byLayoutCommand: true }),
          runtime.ensureRestoredPaneStarted(pane)
        )
        for (const open of opens) {
          void open.catch(() => {})
        }
        views.push(runtime.settledPaneForAttach(pane), runtime.settledPaneForAttach(pane))
        return true
      },
      spawn: committingSpawn(runtime, async (args) => {
        spawns.push(args.sessionId)
        if (!succeeds || args.sessionId === RUNNING) {
          throw new Error('spawn failed')
        }
        return { id: 'replacement' }
      })
    })
    const result = await runtime.restartAgentPaneInPlace(RUNNING, {
      agent: 'claude',
      providerSession
    })
    const attached = await Promise.all(views)
    const joined = await Promise.all(opens)
    expect(spawns).toHaveLength(1)
    expect(spawns[0]).not.toBe(RUNNING)
    if (outcome === 'sleep' || outcome === 'slept') {
      expect(result).toEqual({ ok: false, reason: 'create_failed' })
      expect(joined).toEqual([null, null])
      const absent = outcome === 'slept' ? null : undefined
      expect(attached.map((view) => view.ptyId)).toEqual([absent, absent])
    } else if (succeeds) {
      expect(result).toMatchObject({ ok: true, ptyId: 'replacement' })
      expect(joined.map((pty) => pty?.id)).toEqual(['replacement', 'replacement'])
      expect(attached.map((view) => view.ptyId)).toEqual(['replacement', 'replacement'])
      expect(await runtime.ensureRestoredPaneStarted(pane)).toEqual({ id: 'replacement' })
      expect(spawns).toHaveLength(1)
    } else {
      expect(result).toEqual({ ok: false, reason: 'create_failed' })
      expect(joined).toEqual([null, null])
      expect(attached).toMatchObject([
        { consumed: false, resumable: true },
        { consumed: false, resumable: true }
      ])
    }
  }
)

it('does not stop a new process registered on the same terminal during checks', async () => {
  const { runtime, stopped } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
  const record = runtime['ptysById'].get(RUNNING)!
  const result = await runtime.restartAgentPaneInPlace(
    RUNNING,
    { agent: 'claude', providerSession },
    () => {
      Object.assign(record, { incarnationId: 'successor' })
      return true
    }
  )
  expect(stopped).toEqual([])
  expect(result).toEqual({ ok: false, reason: 'not_local' })
})

it("continues another organization's Claude chat only on a consented move to the selected account", async () => {
  const launches: { env?: string; onCommand: boolean }[] = []
  for (const [allowed, useSelectedAccount] of [
    [false, true],
    [true, false],
    [true, true]
  ]) {
    const { runtime, store } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
    const settings = {
      ...getDefaultSettings(tmpdir()),
      claudeAccountSwitchAcrossOrganizations: allowed
    }
    Object.assign(store, { getSettings: () => settings })
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => 'claude',
      stopAndWait: async (id) => {
        await runtime.onPtyExit(id, 0, undefined, {
          providerExitObserved: true,
          hostExitConfirmed: true
        })
        return true
      },
      spawn: committingSpawn(runtime, async (args) => {
        launches.push({
          env: args.env?.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG,
          onCommand: Boolean(args.command?.includes('CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG'))
        })
        return { id: 'replacement' }
      })
    })
    await runtime.restartAgentPaneInPlace(RUNNING, {
      agent: 'claude',
      providerSession,
      ...(useSelectedAccount && { useSelectedAccount: true as const })
    })
    rmSync(folder, { recursive: true, force: true })
  }
  // On the launched command only: in the shell's env it would outlive the restart (and miss WSL).
  expect(launches).toEqual([
    { env: undefined, onCommand: false },
    { env: undefined, onCommand: false },
    { env: undefined, onCommand: true }
  ])
})
