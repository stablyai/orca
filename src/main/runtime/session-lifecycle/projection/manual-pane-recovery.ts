import { isLocalLivePty } from '../../terminal/identity/terminal-pane-account-match'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import { isEquivalentPaneKey } from '../../orchestration/db/pane-key-match'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { WorktreeSleepResumeCapture } from '../../terminal/stop/worktree-sleep-resume-records'
import type { PaneRestartSession } from './restart-agent-pane-types'
import { conversationLaunchStatement, launchStatement } from '../../terminal/launch/launch-evidence'
import {
  isResumableTuiAgent,
  type AgentProviderSessionMetadata,
  type SleepingAgentLaunchConfig,
  type SleepingAgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { agentProviderSessionsEqual } from '../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

/** The settings a moved conversation resumes with: a report or saved row that names it decides, and
 *  the terminal's own launch only when neither does. */
export function movedConversationLaunchConfig(
  pty: RuntimePtyWorktreeRecord,
  moved: { agent: string; providerSession: AgentProviderSessionMetadata },
  rows: readonly AgentStatusIpcPayload[] | undefined,
  saved: SleepingAgentSessionRecord | undefined
): SleepingAgentLaunchConfig | undefined {
  const names = (agent?: string, session?: AgentProviderSessionMetadata): boolean =>
    agent === moved.agent && agentProviderSessionsEqual(agent, session, moved.providerSession)
  const row = rows?.find((candidate) => names(candidate.agentType, candidate.providerSession))
  const stated = row && conversationLaunchStatement(pty, row)
  if (stated !== undefined) {
    return stated ?? undefined
  }
  if (saved && names(saved.agent, saved.providerSession)) {
    return saved.launchConfig
  }
  return row ? undefined : (pty.launchConfig ?? undefined)
}

// A detached pane can have exact adapter evidence but no hook row left to capture.
export function retainManualResume(
  capture: WorktreeSleepResumeCapture | null,
  pty: RuntimePtyWorktreeRecord,
  paneKey: string,
  { agent, providerSession }: PaneRestartSession
): boolean {
  const entry = capture?.get(pty.ptyId)
  if (
    !entry ||
    entry.retiredPaneKeys.some((key) => isEquivalentPaneKey(key, paneKey)) ||
    !providerSession ||
    !isResumableTuiAgent(agent)
  ) {
    return false
  }
  const matches = entry.records.filter((row) => isEquivalentPaneKey(row.paneKey, paneKey))
  if (matches.length > 1) {
    return false
  }
  const [record] = matches
  if (record) {
    if (
      record.agent !== agent ||
      !agentProviderSessionsEqual(agent, providerSession, record.providerSession)
    ) {
      return false
    }
    record.paneKey = paneKey
    record.tabId = parsePaneKey(paneKey)?.tabId
    return true
  }
  entry.launchUnknown = launchStatement(pty, agent) === undefined
  const now = Date.now()
  entry.records.push({
    paneKey,
    worktreeId: pty.worktreeId,
    agent,
    providerSession,
    state: 'done',
    prompt: '',
    capturedAt: now,
    updatedAt: now,
    connectionId: null,
    origin: 'worktree-sleep',
    restoreOnTabOpenOnly: true,
    launchConfig: pty.launchConfig ?? undefined
  })
  return true
}

export function paneStartRejected(error: unknown, uncommittedMove: boolean) {
  if (!(error instanceof Error)) {
    return false
  }
  if (['tab_not_found', 'terminal_split_source_not_found'].includes(error.message)) {
    return true
  }
  return (
    uncommittedMove &&
    ([
      'pane_restart_resume_unavailable',
      'pane_restart_superseded',
      'pane_restart_dispatch_changed',
      'pane_restart_account_changed'
    ].includes(error.message) ||
      /^(?:spawn )?(?:ENOENT|EACCES|ENOEXEC)$/.test(error.message) ||
      ('code' in error && ['ENOENT', 'EACCES', 'ENOEXEC'].includes(String(error.code))))
  )
}

export function trackSuccessor(
  session: PaneRestartSession,
  paneKey: string,
  worktreeId: string,
  readPane: (id: string) => RuntimePtyWorktreeRecord | undefined
) {
  let successor: RuntimeTerminalCreate | undefined
  const matches = (id: string) => {
    const pty = readPane(id)
    return (
      !!successor &&
      successor.ptyId === id &&
      successor.paneKey === paneKey &&
      !successor.isReattach &&
      successor.agentSessionDisposition !== 'adopted' &&
      pty?.worktreeId === worktreeId &&
      successor.worktreeId === worktreeId &&
      !successor.agentResumeRefused &&
      !successor.agentResumeUnavailable &&
      successor.launchAgent === session.agent &&
      !!successor.incarnationId &&
      pty?.incarnationId === successor.incarnationId &&
      isLocalLivePty(pty) &&
      !!session.providerSession &&
      agentProviderSessionsEqual(
        session.agent,
        session.providerSession,
        successor.resumeProviderSession
      )
    )
  }
  return {
    ready: Promise.withResolvers<boolean>(),
    note(result: RuntimeTerminalCreate) {
      successor = result
    },
    matches,
    assertCurrent() {
      if (!successor?.ptyId || !matches(successor.ptyId)) {
        throw new Error('pane_restart_wrong_successor')
      }
    }
  }
}
