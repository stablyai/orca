import { makePty } from '../../terminal/recovery/terminal-usage-limit.test-fixture'
import type { OwnedMobileTerminalCreateOptions } from '../../terminal/launch/mobile-terminal-create'
import { AutomaticPaneMover } from './automatic-pane-move'
import { deliverStartupFollowupPrompt } from '../../workspaces/startup/runtime-worktree-startup-readiness'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../construction/test-context/runtime-store-partial-fixture'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import { registerBoundPty } from '../../terminal/layout/bind-first-pane.test-fixture'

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
  return { runtime, stopped }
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
  const { runtime } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
  const stopAndWait = vi.fn(async () => true)
  const spawnCalls: unknown[] = []
  runtime.setPtyController({
    write: () => true,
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
  const capturedCreateOpts: { historySeed?: { data: string; cols: number; rows: number } }[] = []
  const createSpy = vi.fn(
    async (
      _worktreeId: string,
      _activate: boolean,
      _afterTabId: string | undefined,
      opts?: { historySeed?: { data: string; cols: number; rows: number } }
    ) => {
      if (opts) {
        capturedCreateOpts.push(opts)
      }
      return { tab: { status: 'ready', ptyId: 'pty-replacement' } }
    }
  )
  Object.defineProperty(runtime, 'createRuntimeOwnedMobileSessionTerminal', {
    value: createSpy,
    configurable: true
  })

  const result = await runtime.restartAgentPaneInPlace(RUNNING, {
    agent: 'claude',
    providerSession
  })

  expect(result).toEqual({ ok: true, ptyId: 'pty-replacement' })
  expect(stopAndWait).toHaveBeenCalledTimes(1)
  expect(stopAndWait).toHaveBeenCalledWith(RUNNING)
  expect(createSpy).toHaveBeenCalledTimes(1)
  expect(capturedCreateOpts[0]?.historySeed).toMatchObject({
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

it('keeps a stalled replacement owned and blocks stale account attribution and continuation', async () => {
  vi.useFakeTimers()
  try {
    const { runtime } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
    const created = Promise.withResolvers<{ tab: { status: string; ptyId: string } }>()
    const options = Promise.withResolvers<OwnedMobileTerminalCreateOptions>()
    const create = (
      _id: string,
      _active: boolean,
      _after: undefined,
      opts: OwnedMobileTerminalCreateOptions
    ) => {
      opts.onPtySpawnDispatched?.()
      options.resolve(opts)
      return created.promise
    }
    Object.defineProperty(runtime, 'createRuntimeOwnedMobileSessionTerminal', { value: create })
    const restart = vi.spyOn(runtime, 'restartAgentPaneInPlace')
    const mover = new AutomaticPaneMover({
      isSwitchingEnabled: () => true,
      continuesAfterUsageLimit: () => true,
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: runtime.restartAgentPaneInPlace.bind(runtime)
    })
    const paneKey = `${TAB}:${LEAF}`
    const pty = makePty(RUNNING)
    const pane = { agent: 'claude' as const, paneKey, session: providerSession, pty }
    let host = 'b'
    const noteRestarted = vi.fn()
    const moved = mover.movePane(
      'claude',
      {
        agents: ['claude'],
        resumes: true,
        panes: async () => [pane],
        paneAccount: () => 'a',
        hostAccount: () => host,
        noteRestarted
      },
      pane,
      { deadline: Date.now() + 50 }
    )
    const { startupFollowup } = await options.promise
    await vi.advanceTimersByTimeAsync(51)
    expect(await moved).toEqual({ moved: false, reason: 'timeout' })
    registerBoundPty(runtime, 'challenger', WORKSPACE, null, { tabId: TAB, leafId: LEAF })
    expect(
      await runtime.restartAgentPaneInPlace('challenger', { agent: pane.agent, providerSession })
    ).toEqual({
      ok: false,
      reason: 'busy'
    })
    vi.spyOn(runtime, 'launchedAgentHostProvesAgent').mockReturnValue(false)
    vi.spyOn(runtime, 'launchedAgentHostProvesShellAlone').mockReturnValue(false)
    const write = vi.fn()
    expect(
      await deliverStartupFollowupPrompt(
        runtime,
        {
          getPtyId: () => 'next',
          getForegroundProcess: async () => 'claude',
          write,
          subscribeToData: () => () => {},
          readRecentOutput: () => undefined
        },
        'next',
        startupFollowup!,
        startupFollowup
      )
    ).toBe(false)
    expect(write).not.toHaveBeenCalled()
    host = 'c'
    created.resolve({ tab: { status: 'ready', ptyId: 'next' } })
    await restart.mock.results[0].value
    expect(noteRestarted).toHaveBeenCalledWith('next', undefined, expect.anything())
  } finally {
    vi.useRealTimers()
  }
})
