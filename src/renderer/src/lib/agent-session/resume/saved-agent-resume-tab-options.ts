import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  getConnectionIdForWorktreeCopy,
  getConnectionIdFromState
} from '@/lib/workspace/ownership/connection-owner-resolution'
import { buildAgentResumeStartupPlan } from '../../../../../shared/agent-launch/startup/tui-agent-resume-startup'
import { tuiAgentToAgentKind } from '../../../../../shared/agent-status/identity/agent-kind'
import {
  resolveRuntimeHostReportedPlatform,
  resolveRuntimeHostTerminalWindowsShell,
  resolveSshHostReportedPlatform,
  resolveAgentResumeLaunchTarget
} from '@/lib/agent-session/resume/agent-resume-launch-target'
import type { AgentResumeLaunchTarget } from '@/lib/agent-session/resume/agent-resume-launch-target'
import {
  getExecutionHostIdForWorktree,
  getKnownExecutionHostIdForWorktree
} from '@/lib/workspace/ownership/worktree-runtime-owner'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { resolveResumeLaunchRecipe } from '../../../../../shared/agent-launch/choices/resume-launch-recipe'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AppState } from '@/store/types'

function getResumeLaunchTarget(
  state: AppState,
  worktreeId: string,
  startupCwd: string | undefined,
  shellOverride: string | undefined
): AgentResumeLaunchTarget & { launchCwd: string | undefined; isRemote: boolean } {
  const knownHostId = getKnownExecutionHostIdForWorktree(state, worktreeId)
  const executionHostId = knownHostId ?? getExecutionHostIdForWorktree(state, worktreeId)
  const worktree = state.getKnownWorktreeById(worktreeId, executionHostId)
  const connectionId = knownHostId
    ? getConnectionIdForWorktreeCopy(state, worktreeId, knownHostId)
    : getConnectionIdFromState(state, worktreeId)
  const launchCwd = startupCwd ?? worktree?.path
  const statuses = readRuntimeStatuses()
  return {
    ...resolveAgentResumeLaunchTarget({
      projectRuntime:
        executionHostId === 'local'
          ? getLocalProjectExecutionRuntimeContext(state, worktreeId)
          : undefined,
      connectionId,
      executionHostId,
      worktreePath: launchCwd,
      terminalWindowsShell: state.settings?.terminalWindowsShell,
      tabShellOverride: shellOverride,
      remotePlatform: resolveSshHostReportedPlatform(
        state,
        executionHostId,
        runtimeEnvironmentIdUnlessTwin(state, worktreeId),
        connectionId
      ),
      runtimeHostPlatform: resolveRuntimeHostReportedPlatform(statuses, executionHostId),
      runtimeHostTerminalWindowsShell: resolveRuntimeHostTerminalWindowsShell(
        statuses,
        executionHostId
      )
    }),
    launchCwd,
    isRemote: Boolean(connectionId)
  }
}

export function buildSavedAgentResumeTabOptions(
  state: AppState,
  worktreeId: string,
  record: Pick<
    SleepingAgentSessionRecord,
    'agent' | 'providerSession' | 'launchConfig' | 'connectionId'
  >,
  options: { launchSource: 'sidebar' | 'shortcut'; startupCwd?: string; shellOverride?: string }
) {
  const { agent, providerSession, launchConfig } = record
  const resumeTarget = getResumeLaunchTarget(
    state,
    worktreeId,
    options.startupCwd,
    options.shellOverride
  )
  const startupPlan = buildAgentResumeStartupPlan({
    agent,
    providerSession,
    cmdOverrides: state.settings?.agentCmdOverrides ?? {},
    ...resolveResumeLaunchRecipe(launchConfig, agent, providerSession),
    ...resumeTarget
  })
  if (!startupPlan) {
    return null
  }
  return {
    launchAgent: agent,
    pendingStartup: {
      command: startupPlan.launchCommand,
      ...(startupPlan.env ? { env: startupPlan.env } : {}),
      launchConfig: startupPlan.launchConfig,
      resumeProviderSession: providerSession,
      resumeOrigin: 'saved' as const,
      ...(record.connectionId !== undefined ? { resumeConnectionId: record.connectionId } : {}),
      launchAgent: agent,
      ...(launchConfig ? { agentArgsOverride: startupPlan.launchConfig.agentArgs } : {}),
      ...(startupPlan.startupCommandDelivery
        ? { startupCommandDelivery: startupPlan.startupCommandDelivery }
        : {}),
      showSessionRestoredBanner: true,
      telemetry: {
        agent_kind: tuiAgentToAgentKind(agent),
        launch_source: options.launchSource,
        request_kind: 'resume' as const
      }
    },
    automaticResumeClaim: {
      worktreeId,
      launchAgent: agent,
      providerSession
    }
  }
}
