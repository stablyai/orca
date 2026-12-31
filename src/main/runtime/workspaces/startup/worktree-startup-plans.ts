import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchPreferences } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { resolveStartupAgentLaunchRuntime } from '../../terminal/launch/agent-launch-scope-runtime'
import { toAgentSessionOptions } from '../../session-construction/agent-session/agent-session-launch-options'
import {
  buildWorktreeStartupForAgent,
  buildWorktreeStartupForDraft,
  resolveWorktreeStartupDraftAgent
} from './runtime-worktree-agent-startup'

export type WorktreeStartupPlansHost = {
  getStore(): RuntimeStore | null
  resolveLaunchRuntime(
    repo: Repo,
    agent: TuiAgent,
    scope?: TerminalWorkspaceLaunchScope
  ): ReturnType<typeof resolveStartupAgentLaunchRuntime>
}

/** Plans the agent a workspace starts with, from a prompt or an unsent draft. */
export class WorktreeStartupPlans {
  constructor(private readonly host: WorktreeStartupPlansHost) {}

  /** Use forDraft's selection so launches can name the agent before creation. */
  async resolveDraftAgent(repo: Repo, requestedAgent?: TuiAgent): Promise<TuiAgent | null> {
    const store = this.host.getStore()
    if (!store) {
      return null
    }
    return resolveWorktreeStartupDraftAgent({
      repo,
      settings: store.getSettings(),
      ...(requestedAgent ? { requestedAgent } : {})
    })
  }

  async forDraft(
    repo: Repo,
    draft: string,
    requestedAgent?: TuiAgent,
    launchSource?: string,
    inputs?: {
      createdWithAgent?: TuiAgent
      startupAgentArgs?: string | null
      startupSessionOptions?: Parameters<typeof buildWorktreeStartupForDraft>[0]['sessionOptions']
      startupLaunchPreferences?: AgentLaunchPreferences
      /** Actual startup directory once known, so folder rules never leak from `repo.path`. */
      worktreePath?: string
      /** Optional requested terminal subfolder (relative to `worktreePath` or absolute). */
      startupCwd?: string
      /** Skip OpenCode model preflight on throwaway pre-creation validation passes. */
      skipOpenCodeModelPreflight?: boolean
    }
  ): ReturnType<typeof buildWorktreeStartupForDraft> {
    const store = this.host.getStore()
    if (!store) {
      return null
    }
    return buildWorktreeStartupForDraft({
      repo,
      ...(inputs?.worktreePath ? { worktreePath: inputs.worktreePath } : {}),
      ...(inputs?.startupCwd ? { startupCwd: inputs.startupCwd } : {}),
      ...(inputs?.skipOpenCodeModelPreflight ? { skipOpenCodeModelPreflight: true } : {}),
      draft,
      originalAgent: inputs?.createdWithAgent ?? requestedAgent,
      agentArgs: inputs?.startupAgentArgs,
      sessionOptions:
        inputs?.startupSessionOptions ?? toAgentSessionOptions(inputs?.startupLaunchPreferences),
      ...(requestedAgent ? { requestedAgent } : {}),
      ...(launchSource ? { launchSource } : {}),
      settings: store.getSettings(),
      getLaunchRuntime: (agent) => this.host.resolveLaunchRuntime(repo, agent)
    })
  }

  forAgent(
    repo: Repo,
    agent: TuiAgent,
    prompt: string | undefined,
    launchPreferences?: AgentLaunchPreferences,
    launchInputs?: {
      agentArgs?: string | null
      sessionOptions?: Parameters<typeof buildWorktreeStartupForAgent>[0]['sessionOptions']
      extraAgentArgs?: string
      suppressStartupUpdatePrompt?: boolean
      launchSource?: string
      onPromptCarry?: (carried: boolean) => void
      forceLine?: true
      /** The existing workspace it starts in; absent is a new workspace of `repo`. */
      launchScope?: TerminalWorkspaceLaunchScope
      /** Actual startup directory once known, so folder rules never leak from `repo.path`. */
      worktreePath?: string
      /** Optional requested terminal subfolder (relative to `worktreePath` or absolute). */
      startupCwd?: string
      /** Skip OpenCode model preflight on throwaway pre-creation validation passes. */
      skipOpenCodeModelPreflight?: boolean
    }
  ): ReturnType<typeof buildWorktreeStartupForAgent> {
    const store = this.host.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const {
      launchScope,
      worktreePath: explicitWorktreePath,
      startupCwd,
      skipOpenCodeModelPreflight,
      ...startupInputs
    } = launchInputs ?? {}
    const worktreePath = explicitWorktreePath ?? launchScope?.path
    return buildWorktreeStartupForAgent({
      repo,
      ...(worktreePath ? { worktreePath } : {}),
      ...(startupCwd ? { startupCwd } : {}),
      ...(skipOpenCodeModelPreflight ? { skipOpenCodeModelPreflight: true } : {}),
      agent,
      ...(prompt !== undefined ? { prompt } : {}),
      ...(launchPreferences ? { launchPreferences } : {}),
      ...startupInputs,
      settings: store.getSettings(),
      getLaunchRuntime: (agent) => this.host.resolveLaunchRuntime(repo, agent, launchScope),
      toSessionOptions: toAgentSessionOptions
    })
  }
}
