import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  getConnectionIdForWorktreeCopy,
  getConnectionIdFromState
} from '@/lib/workspace/ownership/connection-owner-resolution'
import { toast } from 'sonner'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { requestBackgroundTerminalWorktreeMount } from '@/store/terminals/mounting/background-terminal-worktree-mount'
import { useAppStore } from '@/store/index'
import { findRepoOfWorktree } from '@/store/repos/repo-host-identity'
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
import { readAgentLaunchPreferencesForWorktree } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { resolveResumeLaunchRecipe } from '../../../../../shared/agent-launch/choices/resume-launch-recipe'
import { translate } from '@/i18n/i18n'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'

export type ResumeSleepingAgentSessionsOptions = {
  suppressNavigation?: boolean
  /** A later desktop sweep can recover other records, but only these requested a phone mount. */
  matchesWake?: (record: SleepingAgentSessionRecord) => boolean
  // Mounted in-place wakes own these claim keys until spawn succeeds; generic resume must neither launch nor clear their records.
  skipClaimKeys?: ReadonlySet<string>
  /** Called with the tab id of each freshly launched resume tab, so
   *  navigation-suppressed callers can background-mount exactly those tabs. */
  onSessionLaunched?: (tabId: string) => void
}

type AppStoreState = ReturnType<typeof useAppStore.getState>

function resolveResumeConnectionId(
  state: AppStoreState,
  worktreeId: string,
  executionHostId: ExecutionHostId,
  worktree: ReturnType<AppStoreState['getKnownWorktreeById']>
): string | null | undefined {
  if (parseWorkspaceKey(worktreeId)?.type !== 'folder' && worktree) {
    // Why: a same-id repo on another host or nested SSH target must not lend its connection.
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
  const worktree = state.getKnownWorktreeById(worktreeId, executionHostId)
  // Why: with no copy proven on the host, a listed path still keeps the resume's folder change.
  const launchCwd = (worktree ?? state.getKnownWorktreeById(worktreeId))?.path
  // Why: a folder or nested-SSH workspace on a server runs on its SSH target, not the server.
  const connectionId = resolveResumeConnectionId(state, worktreeId, executionHostId, worktree)
  const resumeTarget = resolveAgentResumeLaunchTarget({
    projectRuntime: isLocalExecutionHost(executionHostId)
      ? getLocalProjectExecutionRuntimeContext(state, worktreeId)
      : undefined,
    connectionId,
    executionHostId,
    worktreePath: launchCwd,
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
  return { resumeTarget, launchCwd }
}

// Mobile wake runs on the desktop host renderer; create recovery tabs without stealing desktop navigation.
export function launchSleepingAgentSession(
  record: SleepingAgentSessionRecord,
  options?: ResumeSleepingAgentSessionsOptions
): boolean {
  const requested = !options?.matchesWake || options.matchesWake(record)
  if (!requested && options?.suppressNavigation) {
    return false
  }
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
    customCliAgents:
      readAgentLaunchPreferencesForWorktree(state, record.worktreeId).customCliAgents ?? [],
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
  // Inventory can finish after the user has selected a chat in this workspace.
  const preserveChat =
    selectActiveTabForWorktree(state, record.worktreeId)?.contentType === 'agent-session'
  const activate = !options?.suppressNavigation && !preserveChat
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
    ...(!activate ? { activate: false, recordInteraction: false } : {})
  })
  state.clearSleepingAgentSession(record.paneKey)
  if (activate) {
    state.setActiveTabType('terminal', record.worktreeId)
  }
  persistAgentLaunchTabOrder(record.worktreeId, tab.id)
  if (requested && options?.onSessionLaunched) {
    options.onSessionLaunched(tab.id)
  } else if (preserveChat && !options?.suppressNavigation) {
    requestBackgroundTerminalWorktreeMount({ worktreeId: record.worktreeId, tabIds: [tab.id] })
  }
  return true
}
