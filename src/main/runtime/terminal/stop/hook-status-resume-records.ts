import {
  canReuseStatusProviderSession,
  capturedResumeRecord,
  liveResumeRecord,
  liveResumeRecordChange,
  recordLaunchConfigForStatus,
  statusRetainsResumableIdentity,
  type ResumeRecordStatus,
  type ResumeRecordTab
} from '../../../../shared/agent-session/lifecycle/resume/agent-resume-record-from-status'
import {
  isPaneSleepRecord,
  normalizeAgentProviderSession,
  type SleepingAgentLaunchConfig,
  type SleepingAgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { agentProviderSessionsEqual } from '../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import type {
  AgentStatusClearIpcPayload,
  AgentStatusIpcPayload
} from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isLocalHookConnectionId } from '../../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import type { CommandOf } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { ReportedLaunch } from '../launch/launch-evidence'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

/** The part of a pane's previous status the next one may inherit its provider session from. */
export type PreviousHookStatus = Pick<
  ResumeRecordStatus,
  'agentType' | 'state' | 'providerSession' | 'executionHost'
> & { launchToken?: string }

/** A hook status with the launch that reported its conversation. */
export type HookResumeStatus = ResumeRecordStatus & { launchToken?: string }

export type TrackedHookStatus = HookResumeStatus & { stateStartedAt?: number }

/** Whether a clear event forgets `status`, matching both connection-wide and conditional refused-resume clears. */
export function matchesHookStatusClear(
  status: TrackedHookStatus,
  clear: AgentStatusClearIpcPayload
): boolean {
  if (!('paneKey' in clear)) {
    return status.connectionId === clear.connectionId
  }
  const refused = clear.refusedResume
  if (!refused) {
    return true
  }
  return Boolean(
    refused.expectedStatus &&
    status.updatedAt <= refused.expectedStatus.receivedAt &&
    status.stateStartedAt === refused.expectedStatus.stateStartedAt &&
    status.agentType === refused.agent &&
    agentProviderSessionsEqual(status.agentType, status.providerSession, refused.providerSession)
  )
}

/** Main's word on the launch behind a report: its note, null for none, undefined when main can't tell. */
export type PaneLaunchConfigOf = (
  paneKey: string,
  report: ReportedLaunch,
  atRest?: boolean
) => SleepingAgentLaunchConfig | null | undefined

/** Main's word on the launch, else the pane's earlier record of this session when main can't tell. */
function statusLaunchConfig(
  statement: SleepingAgentLaunchConfig | null | undefined,
  existing: SleepingAgentSessionRecord | undefined,
  status: ResumeRecordStatus,
  keepsEarlier = true
): SleepingAgentLaunchConfig | undefined {
  return statement === undefined && keepsEarlier
    ? recordLaunchConfigForStatus(existing, status)
    : (statement ?? undefined)
}

/** A sleep's snapshot of this session waits for its wake; a status from no Orca launch neither
 *  replaces it nor inherits its recipe. */
function keepsSleepSnapshot(
  statement: SleepingAgentLaunchConfig | null | undefined,
  existing: SleepingAgentSessionRecord | undefined,
  status: ResumeRecordStatus
): boolean {
  return (
    statement === null &&
    existing !== undefined &&
    isPaneSleepRecord(existing) &&
    recordLaunchConfigForStatus(existing, status) !== undefined
  )
}

/** A window's copy of a record that lacks the settings saved for the same conversation knows less
 *  than main: it never replaces a sleep's snapshot, and any other copy keeps the saved settings. */
export function admittedClientResumeRecord(
  saved: SleepingAgentSessionRecord | undefined,
  sent: SleepingAgentSessionRecord
): SleepingAgentSessionRecord | null {
  const launchConfig = sent.launchConfig
    ? undefined
    : recordLaunchConfigForStatus(saved, {
        agentType: sent.agent,
        providerSession: sent.providerSession
      })
  if (!saved || !launchConfig) {
    return sent
  }
  return isPaneSleepRecord(saved) && !isPaneSleepRecord(sent) ? null : { ...sent, launchConfig }
}

/** A hook row as the window's status entry reads it; null for rows that are not a pane's status. */
export function resumeStatusFromHookRow(
  row: AgentStatusIpcPayload,
  previous: PreviousHookStatus | undefined
): HookResumeStatus | null {
  if (row.providerSessionOnly || row.structuredHost) {
    return null
  }
  const own = normalizeAgentProviderSession(row.providerSession)
  const reused = !own && canReuseStatusProviderSession(previous, row)
  const providerSession = own ?? (reused ? previous.providerSession : undefined)
  const launchToken = reused ? previous.launchToken : row.launchToken
  return {
    paneKey: row.paneKey,
    agentType: row.agentType,
    state: row.state,
    prompt: row.prompt,
    updatedAt: row.receivedAt,
    ...(providerSession ? { providerSession } : {}),
    ...(launchToken ? { launchToken } : {}),
    // Why: the SSH host boundary keeps the id; a WSL relay tag is local transport.
    connectionId: isLocalHookConnectionId(row.connectionId) ? null : row.connectionId,
    lastAssistantMessage: row.lastAssistantMessage,
    interrupted: row.interrupted,
    ...(row.sessionBoundary !== undefined ? { sessionBoundary: row.sessionBoundary } : {}),
    ...(row.mainAgent ? { mainAgent: row.mainAgent } : {}),
    // A status that reuses the pane's session keeps that session's tmux host.
    ...(row.executionHost === 'shared' || (reused && previous.executionHost === 'shared')
      ? { executionHost: 'shared' as const }
      : {}),
    ...(row.worktreeId ? { worktreeId: row.worktreeId } : {})
  }
}

function tabOf(
  session: WorkspaceSessionState,
  paneKey: string
): (worktreeId: string) => ResumeRecordTab | undefined {
  const tabId = parsePaneKey(paneKey)?.tabId
  return (worktreeId) => session.tabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)
}

/**
 * The record-only sleep or wake that applies a hook status to the resume record of a pane the
 * partition holds, by the window's rule; null when the record stays as it is.
 */
export function hookStatusResumeCommand(args: {
  status: HookResumeStatus
  session: WorkspaceSessionState
  worktreeId: string
  launchConfigOf: PaneLaunchConfigOf
}): ((CommandOf<'sleep'> | CommandOf<'wake'>) & { tabId: string }) | null {
  const { status, session, worktreeId } = args
  const tab = tabOf(session, status.paneKey)(worktreeId)
  if (!tab) {
    return null
  }
  const existing = session.sleepingAgentSessionsByPaneKey?.[status.paneKey]
  const retainsResumableIdentity = statusRetainsResumableIdentity(status, status.providerSession)
  const statement = args.launchConfigOf(status.paneKey, status)
  if (keepsSleepSnapshot(statement, existing, status)) {
    return null
  }
  const live = liveResumeRecord({
    entry: status,
    retainsResumableIdentity,
    worktreeIdOf: () => worktreeId,
    tabOf: () => tab,
    capturedAt: status.updatedAt,
    launchConfig: statusLaunchConfig(
      statement,
      existing,
      status,
      status.state !== 'done' || retainsResumableIdentity
    )
  })
  const change = liveResumeRecordChange(existing, live, status)
  if (!change) {
    return null
  }
  const target = { workspace: worktreeId, tabId: tab.id, paneKeys: [status.paneKey] }
  return change === 'clear'
    ? { type: 'wake', ...target, recordOnly: true }
    : { type: 'sleep', ...target, records: [change.set], recordOnly: true }
}

/** The quit capture's records for the panes of one workspace the partition holds. */
export function quitResumeRecords(args: {
  statuses: readonly HookResumeStatus[]
  session: WorkspaceSessionState
  worktreeIdOf: (paneKey: string) => string | null
  launchConfigOf: PaneLaunchConfigOf
  capturedAt: number
}): SleepingAgentSessionRecord[] {
  const tabs = new Map<string, Map<string, ResumeRecordTab>>()
  return args.statuses.flatMap((status) => {
    const existing = args.session.sleepingAgentSessionsByPaneKey?.[status.paneKey]
    const statement = args.launchConfigOf(status.paneKey, status, true)
    if (keepsSleepSnapshot(statement, existing, status)) {
      return []
    }
    const tabId = parsePaneKey(status.paneKey)?.tabId
    if (!tabId) {
      return []
    }
    const tabFor = (worktreeId: string): ResumeRecordTab | undefined => {
      let index = tabs.get(worktreeId)
      if (!index) {
        index = new Map(args.session.tabsByWorktree[worktreeId]?.map((tab) => [tab.id, tab]))
        tabs.set(worktreeId, index)
      }
      return index.get(tabId)
    }
    const record = capturedResumeRecord({
      entry: status,
      existing,
      mode: 'quit',
      capturedAt: args.capturedAt,
      worktreeIdOf: () => status.worktreeId ?? args.worktreeIdOf(status.paneKey),
      tabOf: tabFor,
      launchConfigOf: () => statusLaunchConfig(statement, existing, status)
    })
    // Only a pane this partition holds keeps a record here.
    return record && tabFor(record.worktreeId) ? [record] : []
  })
}
