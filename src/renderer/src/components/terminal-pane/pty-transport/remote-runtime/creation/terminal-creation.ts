import { customAgentIdOfLaunch } from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import { createAgentSessionCreateOperation } from '@/runtime/hosted-terminals/creation/agent-launch/agent-session-create-operation'
import { createAgentSessionTerminalOptions } from '@/runtime/hosted-terminals/creation/agent-launch/agent-session-terminal-options'
import { agentResumeHostAuthorityCapability } from '@/runtime/hosted-terminals/creation/agent-launch/agent-resume-host-authority-capability'
import { runRemoteAgentSessionLaunch } from '@/runtime/hosted-terminals/creation/agent-launch/remote-agent-session-launch'
import type { BoundTerminal } from '../attachment/bound-terminal'
import type { ExecutionHost } from '../attachment/execution-host'
import type { PaneHostCalls } from '../host/pane-host-calls'
import type { RemoteRuntimePtyRecoveryState } from '../recovery/remote-runtime-pty-recovery-state'
import type { IpcPtyTransportOptions, PtyTransport } from '../../pty-transport-types'
import { CreateReplay } from './create-replay'
import type { AskedLaunch, HostAnswers, LaunchInputs } from './create-requests'
import type { StartedSession } from './first-prompt'
import { PaneLaunch, type LaunchTools } from './pane-launch'

type Create = (isCurrent: () => boolean) => Promise<StartedSession | null>

/** Starts the pane's terminal on the host, once: whatever is lost on the way, the pane asks again for that same one. */
export class TerminalCreation {
  private readonly replay: CreateReplay
  private readonly pane: Omit<LaunchInputs, 'asked' | 'answers' | 'worktreeId'>
  private readonly tools: LaunchTools
  private firstCreate: Create | undefined

  constructor(
    environmentId: string,
    options: IpcPtyTransportOptions,
    bound: Pick<BoundTerminal, 'destroyed'>,
    executionHost: Pick<ExecutionHost, 'platform'>,
    recovery: Pick<RemoteRuntimePtyRecoveryState, 'currentPhase' | 'isActive' | 'begin'>,
    hostCalls: Pick<PaneHostCalls, 'callForCreate'>,
    onAttemptFailed: () => void
  ) {
    this.replay = new CreateReplay(bound, recovery, hostCalls, onAttemptFailed)
    this.pane = {
      mounted: { ...options },
      live: options,
      terminalMutationId: createBrowserUuid(),
      agentOperationId: createAgentSessionCreateOperation().clientOperationId
    }
    this.tools = {
      environmentId,
      hostPlatform: () => executionHost.platform,
      hostCalls,
      replay: this.replay,
      agentTerminalOptions: createAgentSessionTerminalOptions(
        options.terminalKittyKeyboardProtocol,
        options.terminalColorQueryReplies
      )
    }
  }

  /** A create was sent and never answered, so the pane may only ask again when the user says so. */
  get mustReconcile(): boolean {
    return this.replay.mustReconcile
  }

  asked(options: Parameters<PtyTransport['connect']>[0]): AskedLaunch {
    const { mounted } = this.pane
    return {
      command: options.command ?? mounted.command,
      startupCommandDelivery: options.startupCommandDelivery ?? mounted.startupCommandDelivery,
      env: options.env ?? mounted.env,
      envToDelete: options.envToDelete ?? mounted.envToDelete,
      launchConfig: options.launchConfig ?? mounted.launchConfig,
      resumeProviderSession: options.resumeProviderSession ?? mounted.resumeProviderSession,
      resumeOrigin: options.resumeOrigin ?? mounted.resumeOrigin,
      launchToken: options.launchToken ?? mounted.launchToken,
      launchAgent: options.launchAgent ?? mounted.launchAgent
    }
  }

  prepare(asked: AskedLaunch, answers: HostAnswers, worktreeId: string): PaneLaunch {
    return new PaneLaunch({ ...this.pane, asked, answers, worktreeId }, this.tools)
  }

  /**
   * Null: gave up, or a newer open took over. After a first try, `launch` is not used: the host may hold what that
   * one asked for, and only the same request finds it again.
   */
  // Why not `async`: the caller must hear of the terminal in the very promise step in which the create ends.
  start(launch: PaneLaunch, isCurrent: () => boolean): Promise<StartedSession | null> {
    if (this.firstCreate) {
      return this.firstCreate(isCurrent)
    }
    const createFirst = (create: Create): Promise<StartedSession | null> => {
      this.firstCreate = create
      return create(isCurrent)
    }
    const { launchAgent, launchConfig, resumeProviderSession } = launch.asked
    // The host's own launch names no custom agent, so it would start plain Claude on another login.
    if (!launchAgent || customAgentIdOfLaunch(launchConfig)) {
      return createFirst(launch.inShell)
    }
    if (this.replay.mustReplayAgentSession) {
      return launch.byHost(isCurrent)
    }
    const hostAuthorityCapability = resumeProviderSession
      ? agentResumeHostAuthorityCapability(launchAgent)
      : undefined
    return runRemoteAgentSessionLaunch({
      environmentId: this.tools.environmentId,
      hostAuthority: () => createFirst(launch.byHost),
      ...(hostAuthorityCapability ? { hostAuthorityCapability } : {}),
      legacy: () => createFirst(launch.inShell)
    })
  }

  cancelWait(): void {
    this.replay.cancelWait()
  }

  /** For a create the host put off or never received. It never ran, so the next open sends its own. */
  forgetReplay(): void {
    this.firstCreate = undefined
  }
}
