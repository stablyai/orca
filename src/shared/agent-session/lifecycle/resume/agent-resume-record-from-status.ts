// Share status-to-resume rules with main so accepted hook statuses can checkpoint panes no window opened.

import {
  managedDataProviderOf,
  MANAGED_DATA_ACCOUNT_RESUME_ENV
} from '../../../agent-launch/environment/managed-data-account-resume'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../agent-status/contracts/agent-status-freshness'
import { agentVerdictFields } from '../../../agent-status/lifecycle/agent-main-agent-verdict'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig,
  SleepingAgentSessionRecord
} from '../agent-session-resume'
import { agentProviderSessionsEqual } from './agent-provider-session-equality'
import { getAgentResumeArgv } from '../../../agent-launch/startup/agent-resume-argv'
import type { AgentStatusEntry } from '../../../agent-status/contracts/agent-status-types'
import { sameOpenCodeStatusAgent } from '../../../agent-status/identity/agent-status-identity'
import {
  recoveryRecordMatches,
  recoveryRecordTargetsSameSession,
  sleepingRecordsEquivalentIgnoringCaptureTime
} from './agent-resume-record-equivalence'
import { resumableAgentOf, savedLaunchConfigOf } from './custom-agent-resume'
import { isCompletedPiCompatibleAgentWithLiveRecoveryRecord } from './live-resume-anchor-record'

export type ResumeRecordStatus = Pick<
  AgentStatusEntry,
  | 'paneKey'
  | 'agentType'
  | 'harness'
  | 'state'
  | 'prompt'
  | 'updatedAt'
  | 'providerSession'
  | 'connectionId'
  | 'terminalTitle'
  | 'lastAssistantMessage'
  | 'terminalResumeEligible'
  | 'executionHost'
  | 'interrupted'
  | 'mainAgent'
  | 'worktreeId'
  | 'sessionBoundary'
  | 'resumeRetired'
>

export type ResumeRecordTab = { id: string; title?: string }

export function copyLaunchConfig(config: SleepingAgentLaunchConfig): SleepingAgentLaunchConfig {
  return {
    ...(config.agentCommand ? { agentCommand: config.agentCommand } : {}),
    agentArgs: config.agentArgs,
    agentEnv: { ...config.agentEnv },
    ...(config.ompResumeFilePath ? { ompResumeFilePath: config.ompResumeFilePath } : {}),
    ...(config.launchModelArgs ? { launchModelArgs: config.launchModelArgs } : {}),
    ...(config.launchModelCommand ? { launchModelCommand: config.launchModelCommand } : {}),
    ...(config.launchModelAgentArgs ? { launchModelAgentArgs: config.launchModelAgentArgs } : {}),
    ...(config.forkParentSessionId ? { forkParentSessionId: config.forkParentSessionId } : {})
  }
}

export function resumeRecordFromStatus(args: {
  entry: ResumeRecordStatus
  worktreeId: string
  /** Read only once the status can leave a record: a snapshot replays hundreds of statuses. */
  tabOf?: () => ResumeRecordTab | undefined
  capturedAt: number
  launchConfig?: SleepingAgentLaunchConfig
  origin?: SleepingAgentSessionRecord['origin']
}): SleepingAgentSessionRecord | null {
  const agent = resumableAgentOf(args.entry.agentType, args.entry.harness)
  if (
    args.entry.terminalResumeEligible === false ||
    args.entry.resumeRetired === true ||
    args.entry.executionHost === 'shared' ||
    !agent ||
    !args.entry.providerSession
  ) {
    return null
  }
  if (!getAgentResumeArgv(agent, args.entry.providerSession)) {
    return null
  }
  const tab = args.tabOf?.()
  const launchConfig = savedLaunchConfigOf(
    args.entry.agentType,
    args.launchConfig,
    args.entry.harness
  )
  return {
    paneKey: args.entry.paneKey,
    ...(tab ? { tabId: tab.id } : {}),
    worktreeId: args.worktreeId,
    agent,
    providerSession: args.entry.providerSession,
    ...(args.entry.connectionId !== undefined ? { connectionId: args.entry.connectionId } : {}),
    prompt: args.entry.prompt,
    state: args.entry.state,
    capturedAt: args.capturedAt,
    updatedAt: args.entry.updatedAt,
    ...((args.entry.terminalTitle ?? tab?.title)
      ? { terminalTitle: (args.entry.terminalTitle ?? tab?.title)! }
      : {}),
    ...(args.entry.lastAssistantMessage
      ? { lastAssistantMessage: args.entry.lastAssistantMessage }
      : {}),
    ...(launchConfig ? { launchConfig: copyLaunchConfig(launchConfig) } : {}),
    ...agentVerdictFields(args.entry),
    ...(args.origin ? { origin: args.origin } : {})
  }
}

/** A status without a provider session keeps the one its pane's previous status named. */
export function canReuseStatusProviderSession(
  previous: Pick<AgentStatusEntry, 'agentType' | 'state'> | undefined,
  next: Pick<AgentStatusEntry, 'agentType' | 'state'>
): previous is Pick<AgentStatusEntry, 'agentType' | 'state'> {
  return (
    previous !== undefined &&
    previous.agentType === next.agentType &&
    (previous.state !== 'done' || next.state === 'done')
  )
}

/** A finished turn of a resumable agent still names a session its pane can resume. */
export function statusRetainsResumableIdentity(
  status: Pick<AgentStatusEntry, 'agentType' | 'harness' | 'state'>,
  providerSession: AgentProviderSessionMetadata | undefined
): boolean {
  const agent = resumableAgentOf(status.agentType, status.harness)
  return (
    status.state === 'done' &&
    agent !== null &&
    providerSession !== undefined &&
    getAgentResumeArgv(agent, providerSession) !== null
  )
}

/** The recipe a pane's earlier record kept, when it records this status's own session. */
export function recordLaunchConfigForStatus(
  record:
    | Pick<SleepingAgentSessionRecord, 'agent' | 'providerSession' | 'launchConfig'>
    | undefined,
  status: Pick<AgentStatusEntry, 'agentType' | 'harness' | 'providerSession'>
): SleepingAgentLaunchConfig | undefined {
  return record?.launchConfig &&
    record.agent === resumableAgentOf(status.agentType, status.harness) &&
    status.providerSession &&
    agentProviderSessionsEqual(status.agentType, record.providerSession, status.providerSession)
    ? record.launchConfig
    : undefined
}

// The account locates the conversation even when the launch no longer proves its permissions.
export function savedConversationAccount(
  record: SleepingAgentSessionRecord | undefined,
  status: Pick<AgentStatusEntry, 'agentType' | 'harness' | 'providerSession'>
): SleepingAgentLaunchConfig | undefined {
  if (!record || record.connectionId || !managedDataProviderOf(record.agent)) {
    return
  }
  const id = recordLaunchConfigForStatus(record, status)?.agentEnv[MANAGED_DATA_ACCOUNT_RESUME_ENV]
  return id ? { agentArgs: '', agentEnv: { [MANAGED_DATA_ACCOUNT_RESUME_ENV]: id } } : undefined
}

export function isAccountOnlyLaunchConfig(config: SleepingAgentLaunchConfig): boolean {
  return (
    !config.agentCommand &&
    !config.agentArgs &&
    !config.ompResumeFilePath &&
    !config.forkParentSessionId &&
    !!config.agentEnv[MANAGED_DATA_ACCOUNT_RESUME_ENV] &&
    Object.keys(config.agentEnv).length === 1
  )
}

/** Checkpoint live sessions for terminal loss; finished resumable sessions retain identity but drop turn text. */
export function liveResumeRecord(args: {
  entry: ResumeRecordStatus
  retainsResumableIdentity: boolean
  /** Read only when the status can leave a record. */
  worktreeIdOf: () => string | null
  tabOf: (worktreeId: string) => ResumeRecordTab | undefined
  capturedAt: number
  launchConfig?: SleepingAgentLaunchConfig
}): SleepingAgentSessionRecord | null {
  const worktreeId =
    args.entry.state === 'done' && !args.retainsResumableIdentity ? null : args.worktreeIdOf()
  return worktreeId
    ? resumeRecordFromStatus({
        entry: args.retainsResumableIdentity
          ? { ...args.entry, prompt: '', lastAssistantMessage: undefined }
          : args.entry,
        worktreeId,
        tabOf: () => args.tabOf(worktreeId),
        capturedAt: args.capturedAt,
        launchConfig: args.launchConfig,
        origin: 'live'
      })
    : null
}

export function liveResumeRecordChange(
  existing: SleepingAgentSessionRecord | undefined,
  live: SleepingAgentSessionRecord | null,
  status: Pick<
    AgentStatusEntry,
    'agentType' | 'harness' | 'state' | 'providerSession' | 'sessionBoundary'
  >,
  /** The window's conversation model saw a new conversation; main has no such model and passes nothing. */
  conversationReset = false
): { set: SleepingAgentSessionRecord } | 'clear' | null {
  if (live) {
    // A finished turn's checkpoint must not demote the sleep record of the same conversation (wakes
    // key on its origin), but the record takes the turn's resume settings.
    const next =
      existing?.origin === 'worktree-sleep' &&
      live.state === 'done' &&
      recoveryRecordTargetsSameSession(existing, live)
        ? {
            ...existing,
            providerSession: {
              ...existing.providerSession,
              ...(live.providerSession.model ? { model: live.providerSession.model } : {}),
              effort: live.providerSession.effort,
              permissionMode: live.providerSession.permissionMode
            },
            launchConfig:
              existing.launchConfig &&
              (!live.launchConfig || isAccountOnlyLaunchConfig(live.launchConfig))
                ? existing.launchConfig
                : live.launchConfig
          }
        : live
    return recoveryRecordMatches(existing, next) ? null : { set: next }
  }
  if (!existing) {
    return null
  }
  // Why: a done that names no session is no evidence the conversation ended; a boundary or reset is.
  const keeps =
    status.state === 'done' &&
    !status.providerSession &&
    status.sessionBoundary !== true &&
    status.agentType !== undefined &&
    (existing.agent === resumableAgentOf(status.agentType, status.harness) ||
      sameOpenCodeStatusAgent(existing.agent, status.agentType)) &&
    !conversationReset
  return keeps ? null : 'clear'
}

/** Quit captures keep running agents resumable; periodic capture must not replace a quit record. Null leaves the existing record. */
export function capturedResumeRecord(args: {
  entry: ResumeRecordStatus
  existing: SleepingAgentSessionRecord | undefined
  mode: 'quit' | 'periodic'
  capturedAt: number
  worktreeIdOf: () => string | null
  tabOf: (worktreeId: string) => ResumeRecordTab | undefined
  launchConfigOf: () => SleepingAgentLaunchConfig | undefined
  /** The pane's statuses skip the live path (a mirrored pane), so a finished turn keeps its session here. */
  keepsFinishedSession?: boolean
}): SleepingAgentSessionRecord | null {
  const { entry, existing, mode, capturedAt } = args
  const origin = mode === 'quit' ? ('quit' as const) : ('live' as const)
  if (entry.state === 'done') {
    if (isCompletedPiCompatibleAgentWithLiveRecoveryRecord(entry, existing) && mode === 'quit') {
      const record = { ...existing, capturedAt, origin }
      return sleepingRecordsEquivalentIgnoringCaptureTime(existing, record) ? null : record
    }
    // Why: a turn no capture caught mid-turn would leave a mirrored pane no record. Keep the session
    // by the live path's rule, without turn text.
    if (
      !args.keepsFinishedSession ||
      !statusRetainsResumableIdentity(entry, entry.providerSession)
    ) {
      return null
    }
    const record = liveResumeRecord({
      entry,
      retainsResumableIdentity: true,
      worktreeIdOf: args.worktreeIdOf,
      tabOf: args.tabOf,
      capturedAt,
      launchConfig: args.launchConfigOf()
    })
    if (!record) {
      return null
    }
    if (existing && recoveryRecordTargetsSameSession(existing, record)) {
      const model = record.providerSession.model ?? existing.providerSession.model
      const effort = record.providerSession.effort ?? existing.providerSession.effort
      if (existing.providerSession.model === model && existing.providerSession.effort === effort) {
        return null
      }
      // Why: a settings-only change keeps the existing record's origin and turn fields.
      return {
        ...existing,
        providerSession: {
          ...existing.providerSession,
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {})
        }
      }
    }
    return record
  }
  const worktreeId = args.worktreeIdOf()
  if (!worktreeId) {
    return null
  }
  const record = resumeRecordFromStatus({
    entry,
    worktreeId,
    tabOf: () => args.tabOf(worktreeId),
    capturedAt,
    launchConfig: args.launchConfigOf(),
    origin
  })
  if (
    mode === 'periodic' &&
    existing?.origin === 'quit' &&
    record &&
    recoveryRecordTargetsSameSession(existing, record)
  ) {
    return null
  }
  if (mode === 'periodic' && record && existing) {
    const repairsStaleCapture =
      existing.capturedAt - existing.updatedAt > AGENT_STATUS_STALE_AFTER_MS &&
      record.capturedAt - record.updatedAt <= AGENT_STATUS_STALE_AFTER_MS
    return !repairsStaleCapture &&
      existing.paneKey === record.paneKey &&
      existing.connectionId === record.connectionId &&
      existing.terminalHandle === record.terminalHandle &&
      recoveryRecordMatches(existing, record)
      ? null
      : record
  }
  return record && !sleepingRecordsEquivalentIgnoringCaptureTime(existing, record) ? record : null
}
