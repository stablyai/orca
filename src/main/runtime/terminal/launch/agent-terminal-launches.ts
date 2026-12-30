import type { TerminalWorkspaceCreationEvidence } from './terminal-workspace-launch-target'
import { resolveWorktreeLaunchHost } from '../../workspaces/catalog/worktree-launch-host-repo'
import { agentPromptRidesLaunchCommand } from '#shared/agent-launch/startup/tui-agent-startup'
import { ownerSurfacing } from './terminal-presentation'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { SessionOptionValue } from '#shared/native-chat/input/native-chat-session-options'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { TerminalCreateOptions } from './terminal-create-options'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import type { WorktreeStartupFollowup } from '../../workspaces/startup/runtime-worktree-agent-startup'
import type { StartupFollowupPromptOptions } from '../../workspaces/startup/runtime-worktree-startup-readiness'
import type { TerminalRunFactsRegister } from '../lifecycle/terminal-run-facts'
import type { Repo } from '#shared/repository/repo-types'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'

export type AgentTerminalLaunchOptions = {
  agent: TuiAgent
  prompt: string
  title?: string
  agentArgs?: string | null
  sessionOptions?: Readonly<Record<string, SessionOptionValue>>
  extraAgentArgs?: string
  suppressStartupUpdatePrompt?: boolean
  /** Run now is the user's act; a scheduled run is background and a stopped WSL distro holds it. */
  wslUserAct?: true
  surfaceOwner?: false
  /** Its caller gave up: no terminal spawns and no prompt is delivered after this aborts. */
  signal?: AbortSignal
  onBeforeProviderSpawn?: TerminalCreateOptions['onBeforeProviderSpawn']
  /** Reports whether `prompt` rode the launch line; when given, the caller delivers an uncarried prompt. */
  onStartupPromptCarry?: (carried: boolean) => void
}

export type AgentTerminalLaunchesHost = {
  getStore(): RuntimeStore | null
  resolveWorktree(selector: string): Promise<ResolvedWorktree>
  createTerminal(
    selector: string,
    opts: TerminalCreateOptions,
    ...evidence: TerminalWorkspaceCreationEvidence
  ): Promise<RuntimeTerminalCreate>
  deliverStartupFollowup(
    handle: string,
    followup: WorktreeStartupFollowup,
    options: StartupFollowupPromptOptions
  ): Promise<boolean>
}

/** Launches an agent in a new terminal, and types the prompt its launch line could not carry. */
export class AgentTerminalLaunches {
  constructor(
    private readonly host: AgentTerminalLaunchesHost,
    private readonly terminalRunFacts: TerminalRunFactsRegister
  ) {}

  async launch(
    worktreeSelector: string,
    opts: AgentTerminalLaunchOptions,
    resolvedTarget?: { worktree: ResolvedWorktree; repo: Repo; folderWorkspace?: FolderWorkspace }
  ): Promise<RuntimeTerminalCreate> {
    const worktree = resolvedTarget?.worktree ?? (await this.host.resolveWorktree(worktreeSelector))
    // Repo ids are host-blind; resolve against the worktree owner before quoting its launch (#11163).
    const resolution = resolveWorktreeLaunchHost(this.host.getStore()?.getRepos() ?? [], worktree)
    if (resolution.kind === 'ambiguous') {
      throw new Error('worktree_execution_host_unresolved')
    }
    const repo =
      resolvedTarget?.repo ?? resolution.repo ?? this.host.getStore()?.getRepo(worktree.repoId)
    if (!repo) {
      throw new Error('Repository for the selected workspace is no longer available.')
    }
    const prompt = opts.prompt.trim()
    const commandPrompt = agentPromptRidesLaunchCommand(opts.agent)
    const terminal = await this.host.createTerminal(
      `id:${worktree.id}`,
      {
        startupAgent: opts.agent,
        ...(opts.agentArgs !== undefined ? { agentArgs: opts.agentArgs } : {}),
        ...(opts.sessionOptions !== undefined ? { sessionOptions: opts.sessionOptions } : {}),
        ...(opts.extraAgentArgs !== undefined ? { extraAgentArgs: opts.extraAgentArgs } : {}),
        ...(prompt && commandPrompt
          ? {
              startupPrompt: prompt,
              ...(opts.onStartupPromptCarry
                ? { onStartupPromptCarry: opts.onStartupPromptCarry }
                : {})
            }
          : {}),
        startupPromptCarry: 'force-line',
        startupPromptDelivery: 'auto-submit',
        ...(opts.suppressStartupUpdatePrompt ? { suppressStartupUpdatePrompt: true } : {}),
        title: opts.title,
        ...(opts.wslUserAct ? { wslUserAct: true } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
        ...(opts.onBeforeProviderSpawn
          ? { onBeforeProviderSpawn: opts.onBeforeProviderSpawn }
          : {}),
        ...ownerSurfacing(opts.surfaceOwner !== false)
      },
      undefined,
      worktree,
      resolvedTarget?.folderWorkspace
    )
    if (prompt && !commandPrompt) {
      void this.host.deliverStartupFollowup(
        terminal.handle,
        { agent: opts.agent, prompt },
        { terminalCreation: terminal, ...(opts.signal ? { signal: opts.signal } : {}) }
      )
    }
    return terminal
  }

  /** Types a created terminal's startup follow-up; an adopted pane took none. */
  deliverFollowup(
    terminal: RuntimeTerminalCreate,
    opts: TerminalCreateOptions,
    adoptedStablePane: boolean
  ): RuntimeTerminalCreate {
    const followup = opts.startupFollowup
    if (adoptedStablePane) {
      followup?.onHold?.('launch_binding')
      followup?.onSettled?.(false)
    } else if (followup) {
      const { assertBeforePromptWrite } = followup
      const assertContinuation = () => {
        assertBeforePromptWrite?.()
        if (
          !terminal.ptyId ||
          this.terminalRunFacts.readLastTypedInputAt(terminal.ptyId) !== null
        ) {
          followup.onHold?.(terminal.ptyId ? 'new_input' : 'launch_binding')
          throw new Error('pane_restart_input_held')
        }
      }
      const deliver = () =>
        this.host.deliverStartupFollowup(terminal.handle, followup, {
          terminalCreation: terminal,
          onHold: followup.onHold,
          manualContinuation: followup.manualContinuation,
          signal: followup.manualContinuation?.signal,
          assertContinuation: assertBeforePromptWrite && assertContinuation,
          ...(opts.signal ? { signal: opts.signal } : {})
        })
      const accepted = followup.workerBound
        ? followup.workerBound.then((bound) => {
            if (!bound) {
              followup.onHold?.('launch_binding')
            }
            return bound && deliver()
          })
        : deliver()
      void accepted.then(followup.onSettled)
    }
    return terminal
  }
}
