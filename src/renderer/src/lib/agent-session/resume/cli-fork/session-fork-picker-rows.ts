import {
  AI_VAULT_AGENTS,
  aiVaultHistoryAgents,
  isAiVaultSessionResumableContent,
  type AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  getAiVaultAgentProviderSession,
  type AiVaultForkCommandSession
} from '../../../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import { canResumeAiVaultSessionOnTarget } from '../../../../../../shared/ai-vault/resume/ai-vault-resume-target'
import {
  aiVaultSessionInScope,
  createAiVaultScopeCwdMatcher
} from '../../../../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import { filterAiVaultSessions } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import {
  agentForksThroughChat,
  getAgentForkArgv
} from '../../../../../../shared/agent-launch/startup/agent-resume-argv'
import { isResumableTuiAgent } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

/** A running pane or a typed id with no Session History record, so its folder and Codex home are unknown. */
type UnlistedForkSession = AiVaultForkCommandSession & { cwd: null; codexHome: undefined }

export type SessionForkSource =
  | { kind: 'history-row'; session: AiVaultSession }
  | { kind: 'unlisted'; session: UnlistedForkSession }

export type SessionForkTarget = Pick<
  Parameters<typeof canResumeAiVaultSessionOnTarget>[0],
  'targetStatus' | 'targetWslDistro'
> & {
  targetExecutionHostId: ExecutionHostId | null
  scopePaths: readonly string[]
}

export type SessionForkPane = { title: string; session: UnlistedForkSession }

type SessionForkGroupKind = 'running-here' | 'this-workspace' | 'elsewhere' | 'not-in-history'

export type SessionForkPickerRow = { source: SessionForkSource; title: string | null }
export type SessionForkPickerGroup = {
  kind: SessionForkGroupKind
  rows: readonly SessionForkPickerRow[]
}

type SessionForkCandidates = {
  groupBySession: ReadonlyMap<AiVaultSession, SessionForkGroupKind>
  unlistedPanes: readonly SessionForkPane[]
  knownSessionIds: ReadonlySet<string>
}

const FULL_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function aiVaultSessionForkable(
  session: Pick<AiVaultSession, 'agent' | 'sessionId' | 'structuredSession'> & { filePath?: string }
): boolean {
  const providerSession = getAiVaultAgentProviderSession(session)
  if (!providerSession || !isResumableTuiAgent(session.agent)) {
    return false
  }
  return agentForksThroughChat(session.agent)
    ? Boolean(session.structuredSession)
    : getAgentForkArgv(session.agent, providerSession) !== null
}

/** Keeps the pasted case: Claude names the session file by it. */
export function typedForkSessionId(query: string): string | null {
  const id = query.trim()
  return FULL_UUID.test(id) ? id : null
}

/** The fork edits this workspace, so it never starts in another one's folder. */
export function withForkStartFolder(
  source: SessionForkSource,
  workspacePath: string | null
): SessionForkSource {
  const inWorkspace = createAiVaultScopeCwdMatcher(workspacePath ? [workspacePath] : [])
  return source.kind === 'unlisted' || aiVaultSessionInScope(inWorkspace, source.session)
    ? source
    : { ...source, session: { ...source.session, cwd: null } }
}

export function collectSessionForkCandidates(
  sessions: readonly AiVaultSession[],
  panes: readonly SessionForkPane[],
  target: SessionForkTarget
): SessionForkCandidates {
  const { scopePaths, ...resumeTarget } = target
  const inScope = createAiVaultScopeCwdMatcher(scopePaths)
  const paneByKey = new Map(
    panes.map((pane) => [`${pane.session.agent}:${pane.session.sessionId}`, pane])
  )
  const rowKeys = ({ agent, sessionId }: AiVaultSession) =>
    aiVaultHistoryAgents(agent).map((paneAgent) => `${paneAgent}:${sessionId}`)
  const listedKeys = new Set(sessions.flatMap(rowKeys))
  const groupBySession = new Map<AiVaultSession, SessionForkGroupKind>()
  for (const session of sessions) {
    if (
      !session.subagent &&
      isAiVaultSessionResumableContent(session) &&
      aiVaultSessionForkable(session) &&
      canResumeAiVaultSessionOnTarget({
        ...resumeTarget,
        sessionFilePath: session.filePath,
        sessionExecutionHostId: session.executionHostId
      })
    ) {
      groupBySession.set(
        session,
        rowKeys(session).some((key) => paneByKey.has(key))
          ? 'running-here'
          : aiVaultSessionInScope(inScope, session)
            ? 'this-workspace'
            : 'elsewhere'
      )
    }
  }
  return {
    groupBySession,
    unlistedPanes: [...paneByKey]
      .filter(([key, { session }]) => !listedKeys.has(key) && aiVaultSessionForkable(session))
      .map(([, pane]) => pane),
    knownSessionIds: new Set(
      [...sessions, ...panes.map(({ session }) => session)].map(({ sessionId }) =>
        sessionId.toLowerCase()
      )
    )
  }
}

export function sessionForkPickerGroups(
  candidates: SessionForkCandidates,
  options: {
    query: string
    executionHostId: ExecutionHostId | null
    /** Null while the history or the host's agents load. */
    typedIdAgents: readonly string[] | null
  }
): SessionForkPickerGroup[] {
  const { query, executionHostId, typedIdAgents } = options
  const words = query.toLowerCase().split(/\s+/)
  const rowsByGroup: Record<SessionForkGroupKind, SessionForkPickerRow[]> = {
    'running-here': candidates.unlistedPanes
      .filter(({ title, session }) => {
        const text = `${title} ${session.sessionId} ${session.agent}`.toLowerCase()
        return words.every((word) => text.includes(word))
      })
      .map(({ title, session }) => ({ source: { kind: 'unlisted', session }, title })),
    'this-workspace': [],
    elsewhere: [],
    'not-in-history': []
  }
  const matches = filterAiVaultSessions([...candidates.groupBySession.keys()], {
    query,
    agents: AI_VAULT_AGENTS,
    scope: 'all',
    sort: 'updated',
    activeWorktreePaths: [],
    hideEmptySessions: false
  })
  for (const session of matches) {
    const group = candidates.groupBySession.get(session)
    if (group) {
      rowsByGroup[group].push({ source: { kind: 'history-row', session }, title: session.title })
    }
  }
  const typedId = typedForkSessionId(query)
  if (typedId && typedIdAgents && !candidates.knownSessionIds.has(typedId.toLowerCase())) {
    for (const agent of AI_VAULT_AGENTS) {
      const session: UnlistedForkSession = {
        agent,
        sessionId: typedId,
        cwd: null,
        codexHome: undefined,
        ...(executionHostId ? { executionHostId } : {})
      }
      if (typedIdAgents.includes(agent) && aiVaultSessionForkable(session)) {
        rowsByGroup['not-in-history'].push({ source: { kind: 'unlisted', session }, title: null })
      }
    }
  }
  const order = ['running-here', 'this-workspace', 'elsewhere', 'not-in-history'] as const
  return order
    .map((kind) => ({ kind, rows: rowsByGroup[kind] }))
    .filter(({ rows }) => rows.length > 0)
}
