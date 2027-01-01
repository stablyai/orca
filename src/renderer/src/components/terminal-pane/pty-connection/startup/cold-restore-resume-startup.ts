import { RESUME_COMMAND_REQUIRED } from '#shared/terminal/pty/lifecycle/pane-attach-only-view'
import type {
  DeferredSessionReattachConnectSession,
  ReattachOptions
} from '../reattach/deferred-session-reattach-connect-session'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { mailWakeLaunchToken } from '@/lib/agent-session/resume/sleeping-agent-wake-requests'
import {
  getConnectionIdForWorktreeCopy,
  getConnectionIdFromState
} from '@/lib/workspace/ownership/connection-owner-resolution'
import { normalizeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { useAppStore } from '@/store/index'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { buildAgentResumeStartupPlan } from '../../../../../../shared/agent-launch/startup/tui-agent-resume-startup'
import {
  resolveRuntimeHostReportedPlatform,
  resolveRuntimeHostTerminalWindowsShell,
  resolveSshHostReportedPlatform,
  resolveAgentResumeLaunchTarget
} from '@/lib/agent-session/resume/agent-resume-launch-target'
import {
  agentResumeOriginNamesAnotherExecutionHost,
  sleepingRecordNamesAnotherExecutionHost
} from '@/lib/agent-session/resume/sleeping-record-execution-host-scope'
import { readAgentLaunchPreferencesForWorktree } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { resolveResumeLaunchRecipe } from '../../../../../../shared/agent-launch/choices/resume-launch-recipe'
import { normalizeAgentProviderSession } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  resumableAgentOf,
  savedLaunchConfigOf
} from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import { agentProviderSessionsEqual } from '../../../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'

import type { HeldPaneReopenOutcome } from '@/store/terminals/ownership/newer-daemon-hold-state'
import type { ColdRestoreAgentResumeStartup } from './fresh-spawn-types'

import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase, PaneStartGate } from '../pane-session-field-groups'

export const NOT_REOPENED: HeldPaneReopenOutcome = { reopened: false, agentResumed: false }

type AppState = ReturnType<typeof useAppStore.getState>

/** The agent session a cold restore of this pane would resume; read-only, so pre-spawn checks can share it. */
export function findColdRestoreResumeSource(
  session: Pick<ConnectPanePtySession, 'cacheKey' | 'getSleepingRecordForPane'>,
  state: AppState
) {
  const entry = state.agentStatusByPaneKey.get(session.cacheKey)
  const sleepingRecordEntry = session.getSleepingRecordForPane(state)
  const sleepingRecord = sleepingRecordEntry?.record
  const liveEntry = entry && entry.state !== 'done' ? entry : null
  const agent = resumableAgentOf(
    liveEntry ? liveEntry.agentType : sleepingRecord?.agent,
    liveEntry?.harness
  )
  if (!agent) {
    return null
  }
  const providerSession = normalizeAgentProviderSession(
    liveEntry ? liveEntry.providerSession : sleepingRecord?.providerSession
  )
  return providerSession ? { agent, providerSession, liveEntry, sleepingRecordEntry } : null
}

export type ColdRestoreResumeStartup = {
  buildColdRestoreAgentResumeStartup: () => ColdRestoreAgentResumeStartup | null
}

type ColdRestoreResumeStartupSession = PaneSessionBase &
  PaneStartGate &
  ColdRestoreResumeStartup &
  Pick<
    ConnectPanePtySession,
    'pendingStartupCommand' | 'projectRuntime' | 'worktree' | 'shellOverride'
  >

export function bindBuildColdRestoreAgentResumeStartup(
  session: ColdRestoreResumeStartupSession
): void {
  session.buildColdRestoreAgentResumeStartup = (): ColdRestoreAgentResumeStartup | null => {
    if (session.pendingStartupCommand) {
      return null
    }
    const state = useAppStore.getState()
    const source = findColdRestoreResumeSource(session, state)
    if (!source) {
      return null
    }
    const { agent, providerSession, sleepingRecordEntry } = source
    const entry = source.liveEntry
    const sleepingRecord = sleepingRecordEntry?.record
    const useLiveEntry = entry !== null
    // Resume IDs name host-local transcripts: reject cross-host records, using catalog ownership while the pane transport is unresolved; retain the record for manual recovery.
    if (
      agentResumeOriginNamesAnotherExecutionHost(
        useLiveEntry ? entry.connectionId : sleepingRecord?.connectionId,
        session.executionHostId
      ) ||
      (sleepingRecord && sleepingRecordNamesAnotherExecutionHost(sleepingRecord, state))
    ) {
      return null
    }
    const matchingSleepingRecord =
      sleepingRecord?.agent === agent &&
      agentProviderSessionsEqual(agent, sleepingRecord.providerSession, providerSession)
        ? sleepingRecord
        : undefined
    // A live invocation takes the decision's answer, none included; only otherwise the saved record.
    const launchConfig = entry
      ? savedLaunchConfigOf(
          entry.agentType,
          state.getAgentLaunchConfigForStatusEntry(entry),
          entry.harness
        )
      : matchingSleepingRecord?.launchConfig
    // Quote resume for the live pane’s effective Windows shell rather than the platform’s PowerShell default.
    // Why: a nested-SSH pane on a server runs on its SSH target; the pane's host names a worktree
    // copy, while a folder's own record carries its connection.
    const paneHostId = normalizeExecutionHostId(session.executionHostId)
    const connectionId =
      (paneHostId && parseWorkspaceKey(session.deps.worktreeId)?.type !== 'folder'
        ? getConnectionIdForWorktreeCopy(state, session.deps.worktreeId, paneHostId)
        : getConnectionIdFromState(state, session.deps.worktreeId)) ?? null
    const resumeTarget = resolveAgentResumeLaunchTarget({
      projectRuntime: session.projectRuntime,
      connectionId,
      executionHostId: session.executionHostId,
      worktreePath: session.worktree?.path,
      terminalWindowsShell: state.settings?.terminalWindowsShell,
      tabShellOverride: session.shellOverride,
      // Why the transport's runtime: the pane's own connection names the SSH target's owner.
      remotePlatform: resolveSshHostReportedPlatform(
        state,
        session.executionHostId,
        session.transport.getRuntimeEnvironmentId?.() ?? null,
        connectionId
      ),
      runtimeHostPlatform: resolveRuntimeHostReportedPlatform(
        readRuntimeStatuses(),
        session.executionHostId
      ),
      runtimeHostTerminalWindowsShell: resolveRuntimeHostTerminalWindowsShell(
        readRuntimeStatuses(),
        session.executionHostId
      )
    })
    const startupPlan = buildAgentResumeStartupPlan({
      agent,
      providerSession,
      cmdOverrides: state.settings?.agentCmdOverrides ?? {},
      ...resolveResumeLaunchRecipe(
        launchConfig,
        agent,
        providerSession,
        // Why null: this client's proxy and CA paths are wrong on a paired server.
        session.runtimeEnvironmentId ? null : state.settings
      ),
      customCliAgents:
        readAgentLaunchPreferencesForWorktree(state, session.deps.worktreeId).customCliAgents ?? [],
      platform: resumeTarget.platform,
      agentHostPlatform: resumeTarget.agentHostPlatform,
      shell: resumeTarget.shell,
      launchCwd: session.worktree?.path
    })
    if (!startupPlan) {
      return null
    }
    const coldRestoreLaunchToken = mailWakeLaunchToken(sleepingRecord) ?? createBrowserUuid()
    return {
      agent,
      command: startupPlan.launchCommand,
      env: {
        ...startupPlan.env,
        ORCA_AGENT_LAUNCH_TOKEN: coldRestoreLaunchToken
      },
      launchConfig: startupPlan.launchConfig,
      resumeProviderSession: providerSession,
      connectionId:
        entry?.connectionId !== undefined
          ? entry.connectionId
          : matchingSleepingRecord?.connectionId,
      resumeOrigin: 'saved',
      resumeSource: {
        cancelled: false,
        ...(matchingSleepingRecord ? { record: matchingSleepingRecord } : {}),
        ...(useLiveEntry && entry
          ? {
              expectedStatus: {
                paneKey: session.cacheKey,
                receivedAt: entry.updatedAt,
                stateStartedAt: entry.stateStartedAt
              }
            }
          : {})
      },
      launchToken: coldRestoreLaunchToken,
      useLiveEntry: Boolean(useLiveEntry),
      hasSleepingRecord: Boolean(sleepingRecord),
      sleepingRecordEntry
    }
  }
}

/** Keeps the reattach fallback's actual fresh-agent outcome with the pane's start. */
export function reopenPaneAfterMissingReattach(
  session: Pick<ConnectPanePtySession, 'startFreshColdRestoreAgentResume'>,
  startup: ColdRestoreAgentResumeStartup | null,
  resumedAgent: (ptyId: string) => boolean
): Promise<HeldPaneReopenOutcome> {
  let resumeUnavailable = false
  return session
    .startFreshColdRestoreAgentResume(startup, {
      forceBlankRestoredViewport: true,
      onAgentResumeUnavailable: () => {
        resumeUnavailable = true
      }
    })
    .then(
      (ptyId: string | null) => ({
        reopened: ptyId !== null,
        agentResumed: ptyId !== null && resumedAgent(ptyId) && !resumeUnavailable
      }),
      () => NOT_REOPENED
    )
}

export function reopenWithCommand(
  session: Pick<
    DeferredSessionReattachConnectSession,
    'buildColdRestoreAgentResumeStartup' | 'reportError' | 'settlePaneAttachAttempt'
  >,
  retrySameTarget: (extra: ReattachOptions) => Promise<HeldPaneReopenOutcome>,
  options: ReattachOptions
) {
  const startup = !options.resumeWithCommand && session.buildColdRestoreAgentResumeStartup()
  if (
    startup &&
    startup.agent === 'claude' &&
    startup.command &&
    !startup.resumeSource?.cancelled
  ) {
    return retrySameTarget({ resumeWithCommand: startup })
  }
  session.reportError(RESUME_COMMAND_REQUIRED)
  session.settlePaneAttachAttempt('failed')
  return Promise.resolve(NOT_REOPENED)
}
