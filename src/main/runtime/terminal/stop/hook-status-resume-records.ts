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
  type AgentProviderSessionMetadata,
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
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { sameAgentIdentity } from '../../../../shared/agent-status/title/agent-title-owner'
import { launchStatement, type PtyLaunchFacts } from '../launch/launch-evidence'

/** The part of a pane's previous status the next one may inherit its provider session from. */
export type PreviousHookStatus = Pick<
  ResumeRecordStatus,
  'agentType' | 'state' | 'providerSession' | 'executionHost'
>

export type TrackedHookStatus = ResumeRecordStatus & { stateStartedAt?: number }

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

/** Main's word on a pane's launch as `agent`: its note, null for none, undefined when main can't tell. */
export type PaneLaunchConfigOf = (
  paneKey: string,
  agent: ResumeRecordStatus['agentType']
) => SleepingAgentLaunchConfig | null | undefined

/** Main's word on the launch, else the pane's earlier record of this session when main can't tell. */
export function statusLaunchConfig(
  statement: SleepingAgentLaunchConfig | null | undefined,
  existing: SleepingAgentSessionRecord | undefined,
  status: Pick<ResumeRecordStatus, 'agentType' | 'providerSession'>,
  keepsEarlier = true
): SleepingAgentLaunchConfig | undefined {
  return statement === undefined && keepsEarlier
    ? recordLaunchConfigForStatus(existing, status)
    : (statement ?? undefined)
}

/** Main's word on a PTY's launch, else `pty.launchConfig` or the pane's saved same-session record when unknown. */
export function resolvePaneRestartLaunchConfig(
  pty: PtyLaunchFacts & { launchAgent?: ResumeRecordStatus['agentType'] | null },
  agent: ResumeRecordStatus['agentType'],
  providerSession: AgentProviderSessionMetadata,
  readSession: () =>
    | Pick<WorkspaceSessionState, 'sleepingAgentSessionsByPaneKey'>
    | null
    | undefined,
  paneKey: string | null | undefined
): SleepingAgentLaunchConfig | undefined {
  const statement = launchStatement(pty, agent)
  if (statement !== undefined) {
    return statement ?? undefined
  }
  if (pty.launchConfig && pty.launchAgent && agent && sameAgentIdentity(pty.launchAgent, agent)) {
    return pty.launchConfig
  }
  const saved = paneKey ? readSession()?.sleepingAgentSessionsByPaneKey?.[paneKey] : undefined
  return statusLaunchConfig(statement, saved, { agentType: agent, providerSession })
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

/** A hook row as the window's status entry reads it; null for rows that are not a pane's status. */
export function resumeStatusFromHookRow(
  row: AgentStatusIpcPayload,
  previous: PreviousHookStatus | undefined
): ResumeRecordStatus | null {
  if (row.providerSessionOnly || row.structuredHost) {
    return null
  }
  const own = normalizeAgentProviderSession(row.providerSession)
  const reused = !own && canReuseStatusProviderSession(previous, row)
  const providerSession = own ?? (reused ? previous.providerSession : undefined)
  return {
    paneKey: row.paneKey,
    agentType: row.agentType,
    state: row.state,
    prompt: row.prompt,
    updatedAt: row.receivedAt,
    ...(providerSession ? { providerSession } : {}),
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
  status: ResumeRecordStatus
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
  const statement = args.launchConfigOf(status.paneKey, status.agentType)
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
  statuses: readonly ResumeRecordStatus[]
  session: WorkspaceSessionState
  worktreeIdOf: (paneKey: string) => string | null
  launchConfigOf: PaneLaunchConfigOf
  capturedAt: number
}): SleepingAgentSessionRecord[] {
  const tabs = new Map<string, Map<string, ResumeRecordTab>>()
  return args.statuses.flatMap((status) => {
    const existing = args.session.sleepingAgentSessionsByPaneKey?.[status.paneKey]
    const statement = args.launchConfigOf(status.paneKey, status.agentType)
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
