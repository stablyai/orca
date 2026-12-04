import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentLaunchModeReceipt } from '../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { AgentPermissionChoice } from '../../../../../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import { planStartupWithPromptCandidate } from '../../../../../../../shared/agent-launch/startup/startup-line-prompt-carry'
import { tokenizeStartupCommand } from '../../../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import * as appEnvironment from '../../../../../../../shared/app-lifecycle/app-environment'
import {
  antigravityOrchestrationSandboxBypassRule,
  windowsSandboxCliEscalationRule
} from '../../../../../../../shared/cli/windows-sandbox-cli-escalation'
import { getOrcaDispatchBriefPointerDispatchId } from '../../../../../../../shared/orchestration/workers/dispatch-brief-pointer'
import { OrcaRuntimeService } from '../../../../../orca-runtime'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import {
  WINDOWS_DISPATCH_BRIEF_POINTER_ALLOWED_HINTS,
  buildWindowsDispatchBriefPointerWithHint
} from '../../../../../orchestration/workers/launch/windows-brief-pointer-sandbox-hint'
import { resolveWindowsWorkerStartupPrompt } from './launch/windows-worker-startup-prompt'
import { deliverWorkerDispatchPreamble } from './readiness/deliver-worker-dispatch-preamble'

const DISPATCH_ID = 'ctx_7a1e3c9b4d2f'
const EXPECTED_POINTER =
  'You are a worker started by Orca, the multi-agent IDE you are running in. Get your task from Orca by running `orca orchestration brief --dispatch ctx_7a1e3c9b4d2f`, then follow it.'

const TERMINAL_MODE: AgentLaunchModeReceipt = {
  mode: 'terminal',
  preferred: 'terminal',
  reason: 'requested',
  detail: 'Terminal launch selected.'
}

function makeWindowsStore(overrides?: {
  agentPermissionDefault?: AgentPermissionChoice
  agentPermissionOverrides?: Partial<
    Record<'codex' | 'antigravity' | 'claude', AgentPermissionChoice>
  >
}) {
  const worktreePath = 'C:\\Users\\alice\\repo'
  const repo = {
    id: 'repo_1',
    path: worktreePath,
    displayName: 'repo',
    connectionId: null
  }
  return {
    getSettings: () => ({
      workspaceDir: 'C:\\Users\\alice\\workspaces',
      nestWorkspaces: false,
      refreshLocalBaseRefOnWorktreeCreate: false,
      branchPrefix: '',
      branchPrefixCustom: '',
      ...(overrides?.agentPermissionDefault
        ? { agentPermissionDefault: overrides.agentPermissionDefault }
        : {}),
      ...(overrides?.agentPermissionOverrides
        ? { agentPermissionOverrides: overrides.agentPermissionOverrides }
        : {})
    }),
    getRepo: () => repo,
    getRepos: () => [repo],
    getFolderWorkspace: () => null,
    getWorktreeMeta: () => undefined,
    getAllWorktreeMeta: () => ({}),
    getGitHubCache: () => ({})
  }
}

describe('Windows worker brief pointer sandbox hint (STA-22777)', () => {
  const openDbs: OrchestrationDb[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    while (openDbs.length > 0) {
      openDbs.pop()?.close()
    }
  })

  it('keeps the pointer unchanged on Full access and adds the reused sandbox hint for sandboxed Codex and Antigravity workers', async () => {
    vi.spyOn(appEnvironment, 'hasAppEnvironment').mockReturnValue(true)
    vi.spyOn(appEnvironment, 'getAppEnvironment').mockReturnValue({
      ...appEnvironment.getAppEnvironment(),
      isPackaged: () => true
    })

    const runtimeWithStore = (overrides?: Parameters<typeof makeWindowsStore>[0]) => {
      const store = makeWindowsStore(overrides)
      const runtime = new OrcaRuntimeService(null)
      vi.spyOn(runtime, 'requireStore').mockReturnValue(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the store methods read by resolveWindowsWorkerStartupPrompt.
        store as unknown as ReturnType<OrcaRuntimeService['requireStore']>
      )
      vi.spyOn(runtime, 'showManagedWorktree').mockResolvedValue(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the worktree fields read by resolveWindowsWorkerStartupPrompt.
        {
          id: 'repo_1::C:\\Users\\alice\\repo',
          repoId: 'repo_1',
          path: 'C:\\Users\\alice\\repo'
        } as Awaited<ReturnType<OrcaRuntimeService['showManagedWorktree']>>
      )
      return runtime
    }

    const baseArgs = {
      dispatchId: DISPATCH_ID,
      mode: TERMINAL_MODE,
      reusesTerminal: false,
      retainedChat: false,
      resolvedWorktree: { id: 'repo_1::C:\\Users\\alice\\repo', repoId: 'repo_1' },
      creationTarget: undefined,
      devMode: false,
      platform: 'win32' as const
    }

    // Default Full-access workers get the exact unchanged pointer.
    await expect(
      resolveWindowsWorkerStartupPrompt({
        ...baseArgs,
        runtime: runtimeWithStore({ agentPermissionDefault: 'full-access' }),
        agent: 'codex'
      })
    ).resolves.toBe(EXPECTED_POINTER)
    await expect(
      resolveWindowsWorkerStartupPrompt({
        ...baseArgs,
        runtime: runtimeWithStore({ agentPermissionDefault: 'full-access' }),
        agent: 'antigravity'
      })
    ).resolves.toBe(EXPECTED_POINTER)

    // Non-Full-access Codex gets the reused windows-sandbox-cli-escalation sentence.
    const expectedSandboxedCodex = `${EXPECTED_POINTER} ${windowsSandboxCliEscalationRule('orca', 'worker_done')}`
    await expect(
      resolveWindowsWorkerStartupPrompt({
        ...baseArgs,
        runtime: runtimeWithStore({ agentPermissionDefault: 'ask' }),
        agent: 'codex'
      })
    ).resolves.toBe(expectedSandboxedCodex)

    // Non-Full-access Antigravity gets the closed-list BypassSandbox sentence.
    const expectedSandboxedAgy = `${EXPECTED_POINTER} ${antigravityOrchestrationSandboxBypassRule('orca', ['brief', 'check', 'ask', 'send', 'task-update', 'reply'])}`
    await expect(
      resolveWindowsWorkerStartupPrompt({
        ...baseArgs,
        runtime: runtimeWithStore({ agentPermissionDefault: 'auto' }),
        agent: 'antigravity'
      })
    ).resolves.toBe(expectedSandboxedAgy)

    // Hinted pointers carry and tokenize cleanly on PowerShell and cmd.exe, and match main-process allowed hints only.
    for (const [agent, hintedPointer] of [
      ['codex', expectedSandboxedCodex],
      ['antigravity', expectedSandboxedAgy]
    ] as const) {
      expect(
        getOrcaDispatchBriefPointerDispatchId(
          hintedPointer,
          WINDOWS_DISPATCH_BRIEF_POINTER_ALLOWED_HINTS
        )
      ).toBe(DISPATCH_ID)
      expect(getOrcaDispatchBriefPointerDispatchId(hintedPointer)).toBeNull()
      expect(
        getOrcaDispatchBriefPointerDispatchId(
          `${hintedPointer} Extra spoofed instruction.`,
          WINDOWS_DISPATCH_BRIEF_POINTER_ALLOWED_HINTS
        )
      ).toBeNull()
      for (const shell of ['powershell', 'cmd'] as const) {
        const offered = planStartupWithPromptCandidate(
          {
            agent,
            cmdOverrides: {},
            platform: 'win32',
            shell,
            suppressStartupUpdatePrompt: true
          },
          hintedPointer,
          // Native Windows hosts never prove agent-in-front, so launch-line carry keeps the pointer.
          { provesAgentInFront: false }
        )
        expect(offered.promptCarried).toBe(true)
        const tokenized = tokenizeStartupCommand(offered.plan!.launchCommand, shell)
        expect(tokenized.ok).toBe(true)
        if (tokenized.ok) {
          expect(tokenized.tokens).toContain(hintedPointer)
          const idx = tokenized.tokens.indexOf(hintedPointer)
          expect(tokenized.spans[idx]?.divergesFromShell).toBe(false)
        }
      }
    }

    // Paste path on native Windows also adds the escalation hint only when not on Full access.
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    const run = db.createRun({
      objective: 'Paste hint test',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab_c:leaf_c'
    })
    const { task, dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: 'tab_c:leaf_c' },
      maxDepth: 4,
      taskSpec: 'Sandboxed paste task',
      taskRunId: run.id,
      startOptions: { agent: 'codex' },
      runtimeEpoch: 'epoch_1'
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: 'term_worker',
      paneKey: 'tab_w:leaf_w',
      processIncarnation: 'inc_1',
      worktreeId: 'repo_1::C:\\Users\\alice\\repo',
      effects: [],
      setupState: 'not_applicable',
      terminalOwnership: 'created'
    })

    const runtime = runtimeWithStore({ agentPermissionDefault: 'ask' })
    runtime.setOrchestrationDb(db)
    const sent: string[] = []
    vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockImplementation(async (handle, prompt) => {
      sent.push(prompt)
      return { handle, accepted: true, bytesWritten: prompt.length }
    })
    vi.spyOn(runtime, 'getTerminalOrchestrationCliTarget').mockReturnValue({
      cliCommand: 'orca',
      runsOnNativeWindows: true,
      runsInAntigravity: false,
      agent: 'codex'
    })

    await deliverWorkerDispatchPreamble({
      runtime,
      db,
      structuredSession: null,
      terminalHandle: 'term_worker',
      dispatchId: dispatch.id,
      dispatchDepth: dispatch.depth,
      runId: run.id,
      taskId: task.id,
      taskSpec: task.spec,
      coordinatorHandle: 'term_coord',
      devMode: false,
      requestId: 'req_win_codex_sandboxed',
      launchedAgent: 'codex'
    })
    expect(sent).toEqual([
      buildWindowsDispatchBriefPointerWithHint(dispatch.id, 'orca', 'windows-codex')
    ])
  })
})
