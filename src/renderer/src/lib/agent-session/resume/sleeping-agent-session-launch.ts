import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  getConnectionIdForWorktreeCopy,
  getConnectionIdFromState
} from '@/lib/workspace/ownership/connection-owner-resolution'
import { resolveQualifiedWorktreeExecutionOwner } from '@/lib/workspace/ownership/qualified-worktree-execution-owner'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { findRepoOfWorktree } from '@/store/repos/repo-host-identity'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { buildAgentResumeStartupPlan } from '../../../../../shared/agent-launch/startup/tui-agent-resume-startup'
import { tuiAgentToAgentKind } from '../../../../../shared/agent-status/identity/agent-kind'
import {
  getRepoSshConnectionId,
  isLocalExecutionHost,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { persistAgentLaunchTabOrder } from '@/lib/agent-session/launch/pane/launch-agent-tab-order'
import {
  resolveRuntimeHostReportedPlatform,
  resolveRuntimeHostTerminalWindowsShell,
  resolveSshHostReportedPlatform,
  resolveAgentResumeLaunchTarget
} from '@/lib/agent-session/resume/agent-resume-launch-target'
import type { AgentResumeLaunchTarget } from '@/lib/agent-session/resume/agent-resume-launch-target'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  clientRunsWorkspace,
  runtimeEnvironmentIdUnlessTwin
} from '@/lib/workspace/ownership/resolve-owner'
import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { resolveResumeLaunchRecipe } from '../../../../../shared/agent-launch/choices/resume-launch-recipe'
import { translate } from '@/i18n/i18n'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'

export type ResumeSleepingAgentSessionsOptions = {
  suppressNavigation?: boolean
  // Mounted in-place wakes own these claim keys until spawn succeeds; generic resume must neither launch nor clear their records.
  skipClaimKeys?: ReadonlySet<string>
  /** Called with the tab id of each freshly launched resume tab, so
   *  navigation-suppressed callers can background-mount exactly those tabs. */
  onSessionLaunched?: (tabId: string) => void
}

type AppStoreState = ReturnType<typeof useAppStore.getState>

function resolveResumeWorktree(
  state: AppStoreState,
  worktreeId: string,
  executionHostId: ExecutionHostId
) {
  // Scope to the resolved host; fall back to qualified owner resolution for legacy unstamped rows.
  return (
    state.getKnownWorktreeById(worktreeId, executionHostId) ??
    resolveQualifiedWorktreeExecutionOwner(
      selectWorktreesByRepo(state),
      state.repos,
      worktreeId,
      executionHostId
    )?.worktree
  )
}

function resolveResumeConnectionId(
  state: AppStoreState,
  worktreeId: string,
  executionHostId: ExecutionHostId,
  worktree: ReturnType<typeof resolveResumeWorktree>
): string | null | undefined {
  if (parseWorkspaceKey(worktreeId)?.type !== 'folder' && worktree) {
    // Match both execution host and nested SSH target so twin repos on another host or the same
    // server never supply a different host's SSH connectionId.
    const repo = findRepoOfWorktree(state.repos, worktree)
    if (repo) {
      return getRepoSshConnectionId(repo)
    }
  }
  const copyConnectionId = getConnectionIdForWorktreeCopy(state, worktreeId, executionHostId)
  return copyConnectionId !== undefined
    ? copyConnectionId
    : getConnectionIdFromState(state, worktreeId)
}

function getResumeLaunchContext(
  state: AppStoreState,
  worktreeId: string
): { resumeTarget: AgentResumeLaunchTarget; launchCwd: string | undefined } {
  // The resume tab is created without a shell override, so the global Windows shell wins.
  const executionHostId = getExecutionHostIdForWorktree(state, worktreeId)
  const worktree = resolveResumeWorktree(state, worktreeId, executionHostId)
  // Why: a folder or nested-SSH workspace on a server runs on its SSH target, not the server.
  const connectionId = resolveResumeConnectionId(state, worktreeId, executionHostId, worktree)
  const resumeTarget = resolveAgentResumeLaunchTarget({
    projectRuntime: isLocalExecutionHost(executionHostId)
      ? getLocalProjectExecutionRuntimeContext(state, worktreeId)
      : undefined,
    connectionId,
    executionHostId,
    worktreePath: worktree?.path,
    terminalWindowsShell: state.settings?.terminalWindowsShell,
    remotePlatform: resolveSshHostReportedPlatform(
      state,
      executionHostId,
      worktree?.runtimeOwnerEnvironmentId?.trim() ||
        runtimeEnvironmentIdUnlessTwin(state, worktreeId),
      connectionId
    ),
    runtimeHostPlatform: resolveRuntimeHostReportedPlatform(readRuntimeStatuses(), executionHostId),
    runtimeHostTerminalWindowsShell: resolveRuntimeHostTerminalWindowsShell(
      readRuntimeStatuses(),
      executionHostId
    )
  })
  return { resumeTarget, launchCwd: worktree?.path }
}

// Mobile wake runs on the desktop host renderer; create recovery tabs without stealing desktop navigation.
export function launchSleepingAgentSession(
  record: SleepingAgentSessionRecord,
  options?: ResumeSleepingAgentSessionsOptions
): boolean {
  const state = useAppStore.getState()
  const launchConfig = record.launchConfig
  const { resumeTarget, launchCwd } = getResumeLaunchContext(state, record.worktreeId)
  const startupPlan = buildAgentResumeStartupPlan({
    agent: record.agent,
    providerSession: record.providerSession,
    cmdOverrides: state.settings?.agentCmdOverrides ?? {},
    ...resolveResumeLaunchRecipe(
      launchConfig,
      record.agent,
      record.providerSession,
      // Why null: this client's proxy and CA paths are wrong on a paired server.
      clientRunsWorkspace(state, record.worktreeId) ? state.settings : null
    ),
    platform: resumeTarget.platform,
    agentHostPlatform: resumeTarget.agentHostPlatform,
    shell: resumeTarget.shell,
    launchCwd
  })
  if (!startupPlan) {
    toast.error(
      translate(
        'auto.lib.resume.sleeping.agent.session.f235f604fd',
        'This agent session cannot be resumed.'
      )
    )
    return false
  }

  const expectedStatus = state.agentStatusByPaneKey.get(record.paneKey)
  const tab = state.createTab(record.worktreeId, undefined, undefined, {
    launchAgent: record.agent,
    pendingStartup: {
      command: startupPlan.launchCommand,
      ...(startupPlan.env ? { env: startupPlan.env } : {}),
      launchConfig: startupPlan.launchConfig,
      resumeProviderSession: record.providerSession,
      resumeOrigin: 'saved',
      resumeSource: {
        cancelled: false,
        record,
        ...(expectedStatus
          ? {
              expectedStatus: {
                paneKey: record.paneKey,
                receivedAt: expectedStatus.updatedAt,
                stateStartedAt: expectedStatus.stateStartedAt
              }
            }
          : {})
      },
      launchAgent: record.agent,
      ...(launchConfig ? { agentArgsOverride: startupPlan.launchConfig.agentArgs } : {}),
      ...(startupPlan.startupCommandDelivery
        ? { startupCommandDelivery: startupPlan.startupCommandDelivery }
        : {}),
      showSessionRestoredBanner: true,
      telemetry: {
        agent_kind: tuiAgentToAgentKind(record.agent),
        launch_source: 'sidebar',
        request_kind: 'resume'
      }
    },
    automaticResumeClaim: {
      worktreeId: record.worktreeId,
      launchAgent: record.agent,
      providerSession: record.providerSession,
      recordPaneKey: record.paneKey
    },
    ...(options?.suppressNavigation ? { activate: false, recordInteraction: false } : {})
  })
  state.clearSleepingAgentSession(record.paneKey)
  if (!options?.suppressNavigation) {
    state.setActiveTabType('terminal', record.worktreeId)
  }
  persistAgentLaunchTabOrder(record.worktreeId, tab.id)
  options?.onSessionLaunched?.(tab.id)
  return true
}
