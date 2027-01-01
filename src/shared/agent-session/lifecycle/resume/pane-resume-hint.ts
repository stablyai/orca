// A client's saved conversation for a host pane (#9827): the host resumes it only when it holds no
// record or hook row of its own, so a lost host state still restores what the client last saw.

import { getAgentResumeArgv } from '../../../agent-launch/startup/agent-resume-argv'
import { customAgentIdOfLaunch } from './custom-agent-resume'
import {
  isResumableTuiAgent,
  normalizeAgentProviderSession,
  type ResumableTuiAgent,
  type SleepingAgentSessionRecord
} from '../agent-session-resume'

// Why excluded: these resume from a file path or profile a hint never carries.
const PATH_RESUMED_AGENTS: ReadonlySet<string> = new Set(['pi', 'prime-agent', 'omp', 'hermes'])

// Every resumable agent's id fits: uuids, ses_/session_ prefixes, dated ids.
const HINT_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,511}$/

/** A session id a hint may carry. */
export function isHintSessionId(id: unknown): id is string {
  return typeof id === 'string' && HINT_SESSION_ID.test(id)
}

/** An agent a hint may name: resumable from its session id alone. */
export function isHintResumableAgent(agent: unknown): agent is ResumableTuiAgent {
  return isResumableTuiAgent(agent) && !PATH_RESUMED_AGENTS.has(agent)
}

export type PaneResumeHint = {
  agent: ResumableTuiAgent
  providerSession: {
    key: 'session_id' | 'conversation_id'
    id: string
  }
}

/** The record a hint stands for, or null when it names nothing this host could resume. */
export function paneResumeHintRecord(
  hint: PaneResumeHint,
  pane: { paneKey: string; tabId: string; worktreeId: string },
  now: number
): SleepingAgentSessionRecord | null {
  // Why key and id only: a hint never names a path; agents that resume from a transcript are skipped.
  const providerSession = normalizeAgentProviderSession({
    key: hint.providerSession.key,
    id: hint.providerSession.id
  })
  if (
    !providerSession ||
    !isHintSessionId(providerSession.id) ||
    !isHintResumableAgent(hint.agent) ||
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
  record: Pick<SleepingAgentSessionRecord, 'agent' | 'providerSession' | 'launchConfig'>
): PaneResumeHint | undefined {
  const providerSession = normalizeAgentProviderSession({
    key: record.providerSession.key,
    id: record.providerSession.id
  })
  if (
    !providerSession ||
    !isHintSessionId(providerSession.id) ||
    !isHintResumableAgent(record.agent) ||
    // The hint cannot identify a copy or custom agent, so the host could resume on another login.
    record.launchConfig?.agentCopy ||
    customAgentIdOfLaunch(record.launchConfig)
  ) {
    return undefined
  }
  return {
    agent: record.agent,
    providerSession: { key: providerSession.key, id: providerSession.id }
  }
}
