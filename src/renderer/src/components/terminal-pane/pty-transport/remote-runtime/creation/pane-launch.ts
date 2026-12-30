import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import {
  hostedAgentPromptHostFacts,
  hostedAgentPromptRequest,
  planHostedAgentPrompt,
  type LaunchAgentStartupPromptPlan
} from '@/lib/agent-session/launch/prompt/launch-agent-startup-prompt-plan'
import { pairedAgentLaunchInputs } from '@/lib/agent-session/launch/routing/paired-agent-launch-inputs'
import type { FreshWorkspaceAgentLaunch } from '@/lib/workspace/creation/worktree-startup-payload'
import { agentSessionCreateCapabilities } from '@/runtime/hosted-terminals/creation/agent-launch/agent-session-create-request'
import {
  agentProviderSessionForHostEnsure,
  restoreSourcePaneOptions
} from '@/runtime/hosted-terminals/creation/agent-launch/agent-session-ensure-provider-session'
import type { createAgentSessionTerminalOptions } from '@/runtime/hosted-terminals/creation/agent-launch/agent-session-terminal-options'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { PaneHostCalls } from '../host/pane-host-calls'
import type { CreateReplay } from './create-replay'
import {
  createAgentSessionRequest,
  ensureAgentSessionRequest,
  terminalCreateRequest,
  type LaunchInputs
} from './create-requests'
import type { CreatedSession } from './created-session'
import type { StartedSession } from './first-prompt'

export type LaunchTools = {
  environmentId: string
  hostPlatform: () => NodeJS.Platform | null
  hostCalls: Pick<PaneHostCalls, 'callForCreate'>
  replay: Pick<CreateReplay, 'run'>
  agentTerminalOptions: ReturnType<typeof createAgentSessionTerminalOptions>
}

/** What one open starts. It keeps its requests: a replay after a lost answer must ask for the same thing. */
export class PaneLaunch {
  private readonly terminalRequest: ReturnType<typeof terminalCreateRequest>
  private readonly freshLaunch: FreshWorkspaceAgentLaunch | undefined
  private promptPlan: LaunchAgentStartupPromptPlan | undefined
  private freshInputs: Awaited<ReturnType<typeof pairedAgentLaunchInputs>> | undefined

  constructor(
    private readonly inputs: LaunchInputs,
    private readonly tools: LaunchTools
  ) {
    const { asked, live } = inputs
    this.terminalRequest = terminalCreateRequest(inputs)
    this.freshLaunch = !asked.resumeProviderSession ? live.freshAgentLaunch : undefined
    this.promptPlan = this.planPrompt()
  }

  get asked(): LaunchInputs['asked'] {
    return this.inputs.asked
  }

  /** The shell runs the agent's command, as every host can do. */
  readonly inShell = async (isCurrent: () => boolean): Promise<StartedSession | null> => {
    const fallback = this.freshLaunch?.legacy?.()
    const plan = fallback?.startupPlan
    if (plan && this.freshLaunch?.recovery) {
      Object.assign(this.terminalRequest, {
        command: plan.launchCommand,
        env: plan.env,
        launchConfig: plan.launchConfig,
        startupCommandDelivery: plan.startupCommandDelivery
      })
    }
    const result = await this.tools.replay.run<CreatedSession>(
      'terminal',
      (timeoutMs, reconcileExisting) =>
        this.tools.hostCalls.callForCreate<
          Extract<RpcResultByMethod['terminal.create'], { terminal: unknown }>
        >(
          'terminal.create',
          {
            ...this.terminalRequest,
            ...(reconcileExisting ? { reconcileExisting: true } : {})
          },
          timeoutMs
        ),
      isCurrent
    )
    if (fallback) {
      this.promptPlan = fallback
    }
    return result && this.withFirstPrompt(result)
  }

  /** The host starts the agent itself, or takes up the session it already has. */
  readonly byHost = async (isCurrent: () => boolean): Promise<StartedSession | null> => {
    const { environmentId, hostCalls } = this.tools
    const { asked, answers, mounted } = this.inputs
    const { freshLaunch } = this
    const agent = asked.launchAgent!
    const terminalOptions = await this.tools.agentTerminalOptions(environmentId)
    if (freshLaunch && !this.freshInputs) {
      const inputs = await pairedAgentLaunchInputs({
        ...freshLaunch,
        ...(await agentSessionCreateCapabilities(environmentId)),
        environmentId,
        agent
      })
      // The first answer stays: another one could ask the host for a second agent.
      this.freshInputs ??= inputs
    }
    const { freshInputs } = this
    const prepared = freshInputs && 'preparedAgentCommand' in freshInputs
    if (prepared && freshLaunch?.recovery) {
      return this.inShell(isCurrent)
    }
    // Older hosts keep their existing pane request when these inputs require preparation.
    const composed = freshInputs && !prepared ? freshInputs : null
    const promptRequest =
      composed && this.promptPlan && freshLaunch
        ? hostedAgentPromptRequest(this.promptPlan, freshLaunch.prompt, freshLaunch.promptDelivery)
        : {
            ...(mounted.agentPrompt ? { prompt: mounted.agentPrompt } : {}),
            ...(mounted.agentPromptDelivery ? { promptDelivery: mounted.agentPromptDelivery } : {})
          }

    const providerSession = asked.resumeProviderSession
      ? await agentProviderSessionForHostEnsure(environmentId, asked.resumeProviderSession)
      : undefined
    const sourcePaneOptions =
      providerSession && answers.originOptions.resumeOrigin && mounted.resumeSourcePaneKey
        ? await restoreSourcePaneOptions(environmentId, mounted.resumeSourcePaneKey)
        : {}
    const result = await this.tools.replay.run<CreatedSession>(
      'agent-session',
      (timeoutMs) =>
        providerSession
          ? hostCalls.callForCreate<RpcResultByMethod['terminal.ensureAgentSession']>(
              'terminal.ensureAgentSession',
              ensureAgentSessionRequest(
                this.inputs,
                agent,
                providerSession,
                terminalOptions,
                sourcePaneOptions
              ) satisfies Omit<
                Extract<RpcSendParams<'terminal.ensureAgentSession'>, { kind: 'explicit' }>,
                'agent'
              >,
              timeoutMs
            )
          : hostCalls.callForCreate(
              'terminal.createAgentSession',
              createAgentSessionRequest(
                this.inputs,
                agent,
                composed,
                promptRequest,
                terminalOptions
              ),
              timeoutMs
            ),
      isCurrent
    )
    if (prepared && freshLaunch && !promptRequest.prompt) {
      this.promptPlan = {
        startupPlan: null,
        pasteDraftAfterLaunch: freshLaunch.prompt || null,
        submitPastedPrompt: freshLaunch.promptDelivery !== 'draft'
      }
    }
    return result && this.withFirstPrompt(result)
  }

  /** Only after the create: which way it went can change the plan. */
  private withFirstPrompt(created: CreatedSession): StartedSession {
    const { launchAgent, launchToken } = this.asked
    const firstPrompt =
      this.freshLaunch && this.promptPlan && launchAgent
        ? { agent: launchAgent, launch: this.freshLaunch, plan: this.promptPlan, launchToken }
        : null
    return { ...created, firstPrompt }
  }

  private planPrompt(): LaunchAgentStartupPromptPlan | undefined {
    const { freshLaunch } = this
    const { launchAgent } = this.asked
    const status = freshLaunch
      ? lastVerifiedRuntimeStatus(readRuntimeHostStatusEntry(this.tools.environmentId))
      : null
    const platform = this.tools.hostPlatform() ?? status?.hostPlatform
    return freshLaunch && launchAgent
      ? planHostedAgentPrompt(launchAgent, freshLaunch.prompt, freshLaunch.promptDelivery, {
          ...hostedAgentPromptHostFacts(platform, status?.terminalWindowsShell),
          submitFollowup: true
        })
      : undefined
  }
}
