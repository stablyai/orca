import { useAppStore } from '@/store/index'
import { persistAgentLaunchTabOrder } from '@/lib/agent-session/launch/pane/launch-agent-tab-order'
import {
  notifyAgentLaunchFailure,
  withheldHostRecoveryMessage
} from '@/lib/agent-session/launch/failure/agent-launch-failure'
import { resolveAgentLaunchExecutionContext } from '@/lib/agent-session/launch/new-tab/launch-agent-execution-context'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { readHostAgentStartupSettings } from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import { createWebRuntimeSessionTerminalOnHost } from '@/runtime/hosted-terminals/creation/web-runtime-terminal-creation'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { isWebRuntimeSessionActive } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  resolveAgentStartupPlanInputs,
  type AgentStartupSettings
} from '#shared/agent-launch/startup/agent-startup-plan-inputs'
import {
  withClaudeCloudArg,
  type ClaudeCloudRequest
} from '#shared/agent-launch/startup/claude-cloud-command'
import { buildAgentStartupPlan } from '#shared/agent-launch/startup/tui-agent-startup'
import {
  resolveStartupShell,
  type AgentStartupShell
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { resolveHostAgentStartupShell } from '#shared/shell/launch/windows-terminal-shell'

type LaunchArgs = { worktreeId: string; groupId?: string; request: ClaudeCloudRequest }

/** `unconfirmed`: the host never answered, so a cloud session may already be running. */
export type ClaudeCloudLaunchOutcome = 'launched' | 'failed' | 'unconfirmed'

function planClaudeCloudCommand(
  request: ClaudeCloudRequest,
  host: {
    settings: AgentStartupSettings
    platform: NodeJS.Platform
    shell: AgentStartupShell | undefined
    isRemote: boolean
  }
): { command: string; env?: Record<string, string> } | null {
  const inputs = resolveAgentStartupPlanInputs({
    agent: 'claude',
    ...host,
    // Default arguments configure a local session; a cloud session runs with its own.
    ...(request.kind === 'start' ? { agentArgs: null } : {})
  })
  const plan = buildAgentStartupPlan({ ...inputs, prompt: '', allowEmptyPromptLaunch: true })
  return (
    plan && {
      command: withClaudeCloudArg(
        plan.launchCommand,
        request,
        resolveStartupShell(host.platform, inputs.shell)
      ),
      ...(plan.env ? { env: plan.env } : {})
    }
  )
}

/**
 * Runs Claude's own cloud command in a new terminal tab on the workspace's host.
 *
 * The tab is a plain terminal, not a recorded agent launch: a replayed `--cloud=<goal>` would start
 * a second cloud session.
 */
export async function launchClaudeCloudSession(
  args: LaunchArgs
): Promise<ClaudeCloudLaunchOutcome> {
  const store = useAppStore.getState()
  const environmentId = runtimeEnvironmentIdOrLocalUnlessTwin(store, args.worktreeId)
  if (environmentId && isWebRuntimeSessionActive(environmentId)) {
    return launchOnRuntimeHost(args, environmentId)
  }
  const context = resolveAgentLaunchExecutionContext(store, { worktreeId: args.worktreeId })
  if ('unavailable' in context) {
    notifyAgentLaunchFailure('claude', withheldHostRecoveryMessage(context.unavailable))
    return 'failed'
  }
  const startup = planClaudeCloudCommand(args.request, {
    settings: store.settings ?? {},
    platform: context.resolvedLaunchPlatform,
    shell: context.queuedShell,
    isRemote: context.isRemote
  })
  if (!startup) {
    notifyAgentLaunchFailure('claude')
    return 'failed'
  }
  const tab = store.createTab(args.worktreeId, args.groupId, undefined, {
    pendingStartup: startup,
    viewMode: 'terminal'
  })
  store.setActiveTabType('terminal', args.worktreeId)
  persistAgentLaunchTabOrder(args.worktreeId, tab.id)
  return 'launched'
}

async function launchOnRuntimeHost(
  args: LaunchArgs,
  environmentId: string
): Promise<ClaudeCloudLaunchOutcome> {
  const pairingRevision = getRuntimeEnvironmentRevision(environmentId)
  const status = lastVerifiedRuntimeStatus(readRuntimeHostStatusEntry(environmentId))
  // The command runs on the host, so its settings build it, never this computer's.
  const settings = await readHostAgentStartupSettings({
    environmentId,
    pairingRevision,
    ...(status?.runtimeId ? { runtimeId: status.runtimeId } : {})
  }).catch(() => null)
  const platform = status?.hostPlatform ?? 'linux'
  const startup =
    settings &&
    planClaudeCloudCommand(args.request, {
      settings,
      platform,
      shell: resolveHostAgentStartupShell({
        platform,
        isRemote: true,
        hostTerminalWindowsShell: status?.terminalWindowsShell,
        gitBashAvailable: status?.gitBashAvailable
      }),
      isRemote: true
    })
  if (!startup) {
    notifyAgentLaunchFailure('claude')
    return 'failed'
  }
  const outcome = await createWebRuntimeSessionTerminalOnHost(
    {
      worktreeId: args.worktreeId,
      environmentId,
      ...(pairingRevision === undefined ? {} : { pairingRevision }),
      ...(args.groupId ? { targetGroupId: args.groupId } : {}),
      ...startup,
      viewMode: 'terminal',
      activate: true
    },
    { userAct: true, notifyFailure: false }
  )
  if (outcome.status === 'failed') {
    // Only a start can leave a second cloud session behind.
    if (outcome.unconfirmed && args.request.kind === 'start') {
      return 'unconfirmed'
    }
    notifyAgentLaunchFailure('claude', outcome.message)
    return 'failed'
  }
  useAppStore.getState().setActiveTabType('terminal', args.worktreeId)
  return 'launched'
}
