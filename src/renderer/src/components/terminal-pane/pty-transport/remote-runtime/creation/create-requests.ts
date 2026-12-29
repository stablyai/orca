import type { RuntimeCreateAgentSessionRequest } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { RestoreSpawnIntent } from '#shared/terminal/pty/admission/spawn-admission-contract'
import type { pairedAgentLaunchInputs } from '@/lib/agent-session/launch/routing/paired-agent-launch-inputs'
import { withAgentSessionCreateOperationId } from '@/runtime/hosted-terminals/creation/agent-launch/agent-session-create-operation'
import { agentSessionCreateRequest } from '@/runtime/hosted-terminals/creation/agent-launch/agent-session-create-request'
import type { restoreSourcePaneOptions } from '@/runtime/hosted-terminals/creation/agent-launch/agent-session-ensure-provider-session'
import type { createAgentSessionTerminalOptions } from '@/runtime/hosted-terminals/creation/agent-launch/agent-session-terminal-options'
import { toRuntimeTerminalWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { terminalCreateThemeParams } from '../../../appearance/terminal-view-attributes-publisher'
import type { IpcPtyTransportOptions } from '../../pty-transport-types'
import { REMOTE_RUNTIME_PTY_HONOURS_TAB_SHELL_OVERRIDE } from '../remote-runtime-pty-shell'

/** What an open asks to start: its own options, else the pane's. */
export type AskedLaunch = Pick<
  IpcPtyTransportOptions,
  | 'command'
  | 'startupCommandDelivery'
  | 'env'
  | 'envToDelete'
  | 'launchConfig'
  | 'resumeProviderSession'
  | 'resumeOrigin'
  | 'launchToken'
  | 'launchAgent'
>

/** What the host said it accepts, asked before the create. */
export type HostAnswers = {
  spawnIntentParams: { spawnIntent?: RestoreSpawnIntent }
  originOptions: { resumeOrigin?: 'saved' }
  trustOptions: { trustWorktreeId?: string }
}

export type LaunchInputs = {
  asked: AskedLaunch
  answers: HostAnswers
  worktreeId: string
  /** The pane's options as they were when it was built. */
  mounted: Readonly<IpcPtyTransportOptions>
  /** The same options, read when they are used: the folder can arrive after the pane is built. */
  live: Readonly<IpcPtyTransportOptions>
  /** One per pane, so the host knows a repeated create by it. */
  terminalMutationId: string
  agentOperationId: string
}

type AgentSessionOptions = Awaited<ReturnType<ReturnType<typeof createAgentSessionTerminalOptions>>>

export function terminalCreateRequest({
  asked,
  answers,
  worktreeId,
  mounted,
  live,
  terminalMutationId
}: LaunchInputs) {
  return {
    ...answers.trustOptions,
    worktree: toRuntimeTerminalWorktreeSelector(worktreeId),
    clientMutationId: terminalMutationId,
    ...(asked.command !== undefined ? { command: asked.command } : {}),
    ...(asked.startupCommandDelivery !== undefined
      ? { startupCommandDelivery: asked.startupCommandDelivery }
      : {}),
    ...(asked.env !== undefined ? { env: asked.env } : {}),
    ...(asked.envToDelete !== undefined ? { envToDelete: asked.envToDelete } : {}),
    ...(asked.launchConfig !== undefined ? { launchConfig: asked.launchConfig } : {}),
    ...(asked.resumeProviderSession !== undefined
      ? { resumeProviderSession: asked.resumeProviderSession }
      : {}),
    ...answers.originOptions,
    ...(asked.launchToken !== undefined ? { launchToken: asked.launchToken } : {}),
    ...(asked.launchAgent !== undefined ? { launchAgent: asked.launchAgent } : {}),
    ...(REMOTE_RUNTIME_PTY_HONOURS_TAB_SHELL_OVERRIDE && live.shellOverride
      ? { shell: live.shellOverride }
      : {}),
    ...answers.spawnIntentParams,
    ...terminalCreateThemeParams(mounted.terminalColorQueryReplies),
    ...(mounted.terminalKittyKeyboardProtocol === true
      ? { terminalKittyKeyboardProtocol: true }
      : {}),
    tabId: mounted.tabId,
    leafId: mounted.leafId,
    focus: false,
    // Why: transport backs an already-mounted pane; activation is local state, not permission for remote UI reveal.
    presentation: 'background' as const,
    ...(mounted.activate === true ? { activate: true } : {})
  }
}

export function ensureAgentSessionRequest(
  { asked, answers, worktreeId, mounted }: LaunchInputs,
  agent: TuiAgent,
  providerSession: AgentProviderSessionMetadata,
  terminalOptions: AgentSessionOptions,
  sourcePaneOptions: Awaited<ReturnType<typeof restoreSourcePaneOptions>>
) {
  return {
    kind: 'explicit',
    ...terminalOptions,
    ...answers.originOptions,
    ...sourcePaneOptions,
    worktree: toRuntimeTerminalWorktreeSelector(worktreeId),
    agent,
    providerSession,
    ...(asked.launchConfig?.ompResumeFilePath
      ? { ompResumeFilePath: asked.launchConfig.ompResumeFilePath }
      : {}),
    ...(mounted.agentArgsOverride !== undefined ? { agentArgs: mounted.agentArgsOverride } : {}),
    ...(mounted.agentLaunchPreferences
      ? { launchPreferences: mounted.agentLaunchPreferences }
      : {}),
    placement: { tabId: mounted.tabId, leafId: mounted.leafId },
    presentation: 'background',
    ...answers.spawnIntentParams
  }
}

export function createAgentSessionRequest(
  { answers, worktreeId, mounted, live, agentOperationId }: LaunchInputs,
  agent: TuiAgent,
  /** Null: the host is too old to take these, and gets the pane's own arguments. */
  composed: Exclude<
    Awaited<ReturnType<typeof pairedAgentLaunchInputs>>,
    { preparedAgentCommand: boolean }
  > | null,
  promptRequest: Pick<RuntimeCreateAgentSessionRequest, 'prompt' | 'promptDelivery'>,
  terminalOptions: AgentSessionOptions
): RuntimeCreateAgentSessionRequest {
  return withAgentSessionCreateOperationId(
    {
      ...terminalOptions,
      ...answers.trustOptions,
      ...(live.trustWorktreeId && live.cwd && live.useWorkspaceDefaultCwd !== true
        ? { startupCwd: live.cwd }
        : {}),
      worktree: toRuntimeTerminalWorktreeSelector(worktreeId),
      agent,
      ...(composed
        ? agentSessionCreateRequest({ worktreeId, agent, ...composed, ...promptRequest })
        : promptRequest),
      ...(!composed && mounted.agentArgsOverride !== undefined
        ? { agentArgs: mounted.agentArgsOverride }
        : {}),
      ...(!composed && mounted.agentLaunchPreferences
        ? { launchPreferences: mounted.agentLaunchPreferences }
        : {}),
      placement: { tabId: mounted.tabId, leafId: mounted.leafId },
      presentation: 'background'
    },
    agentOperationId
  )
}
