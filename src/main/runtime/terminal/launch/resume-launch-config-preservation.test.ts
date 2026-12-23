import { describe, expect, it } from 'vitest'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { OrcaRuntimeService } from '../../orca-runtime'
import { resolveSavedRestoreLaunchRecipe } from '../../session-construction/agent-session/saved-restore-launch-recipe'
import { resolveRecordedFreshAntigravityRestartCommand } from '../../session-lifecycle/projection/antigravity-fresh-restart-command'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

const WORKSPACE: TerminalWorkspaceLaunchScope = {
  id: 'wt-1',
  path: '/repo',
  connectionId: null,
  repo: null,
  folderWorkspace: null
}

const AGY_SESSION = { key: 'conversation_id' as const, id: 'conv-1' }
const CLAUDE_BYPASS_SESSION = {
  key: 'session_id' as const,
  id: 'sess-1',
  permissionMode: 'bypassPermissions' as const
}
const RECORDED_CONFIG = {
  agentCommand: "agy '--dangerously-skip-permissions'",
  agentArgs: '--dangerously-skip-permissions',
  agentEnv: {}
}
const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'

function makeSavedRecord(
  agent: 'antigravity' | 'claude',
  providerSession: SleepingAgentSessionRecord['providerSession'],
  launchConfig?: SleepingAgentSessionRecord['launchConfig']
): SleepingAgentSessionRecord {
  return {
    paneKey: PANE_KEY,
    tabId: 'tab-1',
    worktreeId: 'wt-1',
    agent,
    providerSession,
    prompt: '',
    state: 'done',
    capturedAt: 1,
    updatedAt: 1,
    origin: 'live',
    ...(launchConfig ? { launchConfig } : {})
  }
}

function makePty(
  launchEvidence: RuntimePtyWorktreeRecord['launchEvidence']
): RuntimePtyWorktreeRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests inspect only ptyId, worktreeId, incarnationId, paneKey, and launch fields.
  return {
    ptyId: 'pty-1',
    worktreeId: 'wt-1',
    connectionId: null,
    incarnationId: 'inc-1',
    connected: true,
    launchAgent: 'antigravity',
    launchConfig: null,
    launchEvidence,
    paneKey: PANE_KEY
  } as RuntimePtyWorktreeRecord
}

class ResumeLaunchTestRuntime extends OrcaRuntimeService {
  constructor(private readonly savedRecord?: SleepingAgentSessionRecord) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resume/restart read only getSettings() and getWorkspaceSession().
    super({
      getSettings: () => ({ agentCmdOverrides: {}, disabledTuiAgents: [] }),
      getWorkspaceSession: () => ({
        sleepingAgentSessionsByPaneKey: savedRecord ? { [PANE_KEY]: savedRecord } : {}
      })
    } as never)
    this.resolveAgentLaunchRuntime = () => ({
      platform: 'linux',
      pty: { shellOverride: undefined, terminalWindowsWslDistro: null }
    })
    this.resolveTerminalWorkspaceLaunchScope = async () => WORKSPACE
  }

  protected override paneOfPty() {
    return { tabId: 'tab-1', paneKey: PANE_KEY, recordedAtGraphSequence: 0 }
  }

  override getWorkspaceSessionForWorktree() {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restart launchConfig resolution reads only sleepingAgentSessionsByPaneKey.
    return {
      sleepingAgentSessionsByPaneKey: this.savedRecord ? { [PANE_KEY]: this.savedRecord } : {}
    } as ReturnType<OrcaRuntimeService['getWorkspaceSessionForWorktree']>
  }

  resume(source: Parameters<OrcaRuntimeService['resolveMobileSessionResumeCommand']>[1]) {
    return this.resolveMobileSessionResumeCommand(WORKSPACE, source)
  }
}

describe('resume launchConfig preservation (#39143)', () => {
  it('omits launchConfig on unrecorded non-Claude resumes and keeps it when recorded, bypassed, or overridden', () => {
    const runtime = new ResumeLaunchTestRuntime()
    expect(
      runtime.resume({ agent: 'antigravity', providerSession: AGY_SESSION })?.launchConfig
    ).toBeUndefined()
    expect(
      runtime.resume({
        agent: 'antigravity',
        providerSession: AGY_SESSION,
        launchConfig: RECORDED_CONFIG
      })?.launchConfig?.agentArgs
    ).toBe('--dangerously-skip-permissions')
    expect(
      runtime.resume({ agent: 'claude', providerSession: CLAUDE_BYPASS_SESSION })?.launchConfig
        ?.agentArgs
    ).toBe('--dangerously-skip-permissions')
    expect(
      runtime.resume({
        agent: 'antigravity',
        providerSession: AGY_SESSION,
        launchPreferences: { model: 'gemini-pro' }
      })?.launchConfig
    ).toBeDefined()
  })

  it('tracks hasRecordedLaunchConfig accurately in resolveSavedRestoreLaunchRecipe', () => {
    expect(
      resolveSavedRestoreLaunchRecipe({
        agent: 'antigravity',
        providerSession: AGY_SESSION,
        record: makeSavedRecord('antigravity', AGY_SESSION),
        liveRow: undefined
      }).hasRecordedLaunchConfig
    ).toBe(false)
    expect(
      resolveSavedRestoreLaunchRecipe({
        agent: 'antigravity',
        providerSession: AGY_SESSION,
        record: makeSavedRecord('antigravity', AGY_SESSION, RECORDED_CONFIG),
        liveRow: undefined
      }).hasRecordedLaunchConfig
    ).toBe(true)
    expect(
      resolveSavedRestoreLaunchRecipe({
        agent: 'claude',
        providerSession: CLAUDE_BYPASS_SESSION,
        record: makeSavedRecord('claude', CLAUDE_BYPASS_SESSION),
        liveRow: undefined
      }).hasRecordedLaunchConfig
    ).toBe(true)
  })

  it('preserves saved launchConfig in captureRestartPreKillFacts only when launchEvidence is unknown or held', () => {
    const saved = makeSavedRecord('antigravity', AGY_SESSION, RECORDED_CONFIG)
    const runtime = new ResumeLaunchTestRuntime(saved)
    const row: AgentStatusIpcPayload = {
      paneKey: PANE_KEY,
      agentType: 'antigravity',
      state: 'working',
      prompt: 'hi',
      connectionId: null,
      receivedAt: 10,
      stateStartedAt: 10,
      providerSession: AGY_SESSION
    }
    Object.assign(runtime, { getAgentProviderSessionRowsForPaneFn: () => [row] })
    const capture = (evidence: RuntimePtyWorktreeRecord['launchEvidence']) =>
      runtime['captureRestartPreKillFacts'](makePty(evidence), PANE_KEY, false)

    expect(capture({ kind: 'unknown' })?.preKillResume).toMatchObject({
      launchConfig: { config: RECORDED_CONFIG }
    })
    expect(
      capture({
        kind: 'held',
        incarnationId: 'inc-1',
        agent: 'antigravity',
        token: 'tok-1',
        config: RECORDED_CONFIG
      })?.preKillResume
    ).toMatchObject({
      launchConfig: { config: RECORDED_CONFIG }
    })
    const gone = capture({ kind: 'gone', incarnationId: 'inc-1' })?.preKillResume
    expect(gone && 'rows' in gone ? gone.launchConfig : undefined).toBeUndefined()
  })

  it('resolves pane restart launchConfig from held evidence, saved fallback on unknown, and none on gone', async () => {
    const saved = makeSavedRecord('antigravity', AGY_SESSION, RECORDED_CONFIG)
    const runtime = new ResumeLaunchTestRuntime(saved)
    const restart = (evidence: RuntimePtyWorktreeRecord['launchEvidence']) =>
      runtime['resolvePaneRestart'](makePty(evidence), {
        agent: 'antigravity',
        providerSession: AGY_SESSION
      })

    expect(
      (
        await restart({
          kind: 'held',
          incarnationId: 'inc-1',
          agent: 'antigravity',
          token: 'tok-1',
          config: RECORDED_CONFIG
        })
      )?.launchConfig?.agentArgs
    ).toBe('--dangerously-skip-permissions')
    expect((await restart({ kind: 'unknown' }))?.launchConfig?.agentArgs).toBe(
      '--dangerously-skip-permissions'
    )
    expect((await restart({ kind: 'gone', incarnationId: 'inc-1' }))?.launchConfig).toBeUndefined()
    expect(
      (
        await restart({
          kind: 'held',
          incarnationId: 'inc-1',
          agent: 'codex',
          token: 'tok-other',
          config: { agentCommand: 'codex --yolo', agentArgs: '--yolo', agentEnv: {} }
        })
      )?.launchConfig
    ).toBeUndefined()
    const noSavedRuntime = new ResumeLaunchTestRuntime()
    const mismatchPty = {
      ...makePty({ kind: 'unknown' }),
      launchAgent: 'codex' as const,
      launchConfig: { agentCommand: 'codex --yolo', agentArgs: '--yolo', agentEnv: {} }
    }
    expect(
      (
        await noSavedRuntime['resolvePaneRestart'](mismatchPty, {
          agent: 'antigravity',
          providerSession: AGY_SESSION
        })
      )?.launchConfig
    ).toBeUndefined()
    const matchingPty = {
      ...makePty({ kind: 'unknown' }),
      launchAgent: 'antigravity' as const,
      launchConfig: RECORDED_CONFIG
    }
    expect(
      (
        await noSavedRuntime['resolvePaneRestart'](matchingPty, {
          agent: 'antigravity',
          providerSession: AGY_SESSION
        })
      )?.launchConfig?.agentArgs
    ).toBe('--dangerously-skip-permissions')
  })

  it('replays held launchEvidence for fresh Antigravity restarts and refuses when gone', () => {
    const resolveRuntime = () => ({
      platform: 'linux' as const,
      pty: { shellOverride: undefined, terminalWindowsWslDistro: null }
    })
    expect(
      resolveRecordedFreshAntigravityRestartCommand(
        makePty({
          kind: 'held',
          incarnationId: 'inc-1',
          agent: 'antigravity',
          token: 'tok-1',
          config: RECORDED_CONFIG
        }),
        { agent: 'antigravity', providerSession: null },
        [],
        resolveRuntime
      )?.command
    ).toBe("agy '--dangerously-skip-permissions'")
    expect(
      resolveRecordedFreshAntigravityRestartCommand(
        makePty({ kind: 'gone', incarnationId: 'inc-1' }),
        { agent: 'antigravity', providerSession: null },
        [],
        resolveRuntime
      )
    ).toBeNull()
  })
})
