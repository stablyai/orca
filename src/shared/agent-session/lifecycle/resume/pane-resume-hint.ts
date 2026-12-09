// A client's saved conversation for a host pane (#9827): the host resumes it only when it holds no
// record or hook row of its own, so a lost host state still restores what the client last saw.

import type { TuiAgent } from '../../../agent-launch/catalog/tui-agent'
import { getAgentResumeArgv } from '../../../agent-launch/startup/agent-resume-argv'
import {
  isResumableTuiAgent,
  normalizeAgentProviderSession,
  type SleepingAgentSessionRecord
} from '../agent-session-resume'

export type PaneResumeHint = {
  agent: TuiAgent
  providerSession: {
    key: 'session_id' | 'conversation_id'
    id: string
    transcriptPath?: string
    cwd?: string
  }
}

/** The record a hint stands for, or null when it names nothing this host could resume. */
export function paneResumeHintRecord(
  hint: PaneResumeHint,
  pane: { paneKey: string; tabId: string; worktreeId: string },
  now: number
): SleepingAgentSessionRecord | null {
  const providerSession = normalizeAgentProviderSession(hint.providerSession)
  if (
    !providerSession ||
    !isResumableTuiAgent(hint.agent) ||
    !getAgentResumeArgv(hint.agent, providerSession)
  ) {
    return null
  }
  return {
    paneKey: pane.paneKey,
    tabId: pane.tabId,
    worktreeId: pane.worktreeId,
    agent: hint.agent,
    providerSession,
    prompt: '',
    state: 'done',
    capturedAt: now,
    updatedAt: now,
    origin: 'live'
  }
}

/** The hint a client's saved record offers its host, or undefined when it names no conversation. */
export function paneResumeHintFromRecord(
  record: Pick<SleepingAgentSessionRecord, 'agent' | 'providerSession'>
): PaneResumeHint | undefined {
  const providerSession = normalizeAgentProviderSession(record.providerSession)
  if (!providerSession || !isResumableTuiAgent(record.agent)) {
    return undefined
  }
  const { key, id, transcriptPath, cwd } = providerSession
  return {
    agent: record.agent,
    providerSession: {
      key,
      id,
      ...(transcriptPath ? { transcriptPath } : {}),
      ...(cwd ? { cwd } : {})
    }
  }
}
