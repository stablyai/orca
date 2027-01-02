import type { StructuredAgentSessionSinkStatus } from '../../../native-chat/agent-session-wire/observations/structured-agent-session-status-ownership'
import { structuredAgentSessionAgentStatus } from '#shared/agent-session/view/structured-agent-session-agent-status'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '#shared/agent-session/view/structured-agent-session-projection'
import {
  structuredAgentSessionDatedMainAgent,
  structuredAgentSessionRowStateStartedAt
} from '#shared/agent-session/view/structured-agent-session-status-started-at'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  type AgentStatusStructuredSessionSubject,
  parseAgentStatusSubject,
  serializeAgentStatusSubject
} from '#shared/agent-status/contracts/agent-status-subject'
import { childWorkBackgroundCommands } from '#shared/agent-status/lifecycle/agent-background-wait'
import {
  continueMainAgentStatus,
  isAgentStatusHeldOpenByChildWork,
  mainAgentTurnInterrupted
} from '#shared/agent-status/lifecycle/agent-lead-status-fold'
import type { CanonicalStatusRows } from '../rows/canonical-status-rows'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { StatusPublisher } from '../rows/status-publisher'
import type { StatusRowCommits } from '../rows/status-row-commits'
import type { StatusSubscribers } from '../rows/status-subscribers'
import { structuredStatusLegacyEvent } from '../rows/structured-status-event'

/** Publishes the status native chats hold for their own sessions; only that feed can forget it. */
export class StructuredStatusIngest {
  constructor(
    private readonly parts: {
      rows: Pick<HookStatusRows, 'has'>
      canonicalStatus: CanonicalStatusRows
      commits: Pick<StatusRowCommits, 'commit'>
      publisher: Pick<StatusPublisher, 'publish'>
      subscribers: Pick<StatusSubscribers, 'drops'>
    }
  ) {}

  ingest(
    summary: StructuredAgentSessionSinkStatus,
    subject: AgentStatusStructuredSessionSubject
  ): void {
    const parsed = parseAgentStatusSubject(subject)
    if (
      !parsed ||
      parsed.kind !== 'structured-session' ||
      parsed.sessionId !== summary.sessionId ||
      parsed.workspaceId !== summary.workspaceId ||
      !Number.isFinite(summary.updatedAt) ||
      summary.updatedAt < 0
    ) {
      throw new Error('Structured status does not match its trusted owner subject')
    }
    const previous = this.parts.canonicalStatus.store.getParent(parsed)
    if (!summary.status) {
      if (!previous || previous.status) {
        this.parts.canonicalStatus.store.applyMutation({
          parent: { subject: parsed, firstObservedAt: previous?.firstObservedAt ?? Date.now() }
        })
        if (previous?.status) {
          this.dropRow(parsed, previous.status)
        }
      }
      return
    }
    const priorStatus = previous?.status
    // Read canonical children; the summary's task list loses information.
    const childWork = this.parts.canonicalStatus.store.getChildren(parsed)
    const agentStatus = structuredAgentSessionAgentStatus({
      status: summary.status,
      childWork,
      turnOutcome: summary.turnOutcome,
      ...(summary.stopping ? { stopping: summary.stopping } : {}),
      ...(summary.retrying ? { retrying: summary.retrying } : {}),
      ...(summary.awaitsAnswer ? { awaitsAnswer: summary.awaitsAnswer } : {}),
      ...(summary.attentionAsksOnlyQuestions
        ? { attentionAsksOnlyQuestions: summary.attentionAsksOnlyQuestions }
        : {})
    })
    const resetsAt = summary.turnUsageLimitResetsAt
    if (agentStatus.mainAgent.outcome === 'failure' && resetsAt !== undefined) {
      agentStatus.mainAgent.failure = {
        error: 'usage_limit_exceeded',
        usageLimit: resetsAt === null ? {} : { resetsAt }
      }
    }
    const { state, workingMode } = agentStatus
    // Journal dates preserve main-agent continuity across republishing after restart.
    const mainAgent = continueMainAgentStatus(
      priorStatus?.mainAgent,
      structuredAgentSessionDatedMainAgent(agentStatus.mainAgent, summary),
      summary.updatedAt
    )
    const tabId = structuredAgentSessionTabId(parsed.sessionId)
    const paneKey = chatPaneKey(parsed.sessionId)
    if (this.parts.rows.has(paneKey)) {
      throw new Error('Structured status address conflicts with legacy evidence')
    }
    const snapshot = this.parts.canonicalStatus.store.getRevision()
    const observedAt = Math.max(Date.now(), priorStatus?.receivedAt ?? 0)
    const status: AgentStatusIpcPayload = {
      paneKey,
      tabId,
      worktreeId: parsed.workspaceId,
      connectionId: null,
      structuredHost: summary.hostExecutionOwned ? 'owned' : 'held',
      ...(summary.providerSession ? { providerSession: summary.providerSession } : {}),
      state,
      ...(workingMode ? { workingMode } : {}),
      ...(workingMode === 'monitoring'
        ? { backgroundCommands: childWorkBackgroundCommands(childWork) }
        : {}),
      mainAgent,
      // Older readers use interrupted instead of mainAgent.
      interrupted: mainAgentTurnInterrupted(mainAgent),
      prompt: summary.latestPrompt,
      agentType: summary.agent,
      ...(summary.model ? { model: summary.model } : {}),
      ...(summary.toolName ? { toolName: summary.toolName } : {}),
      ...(summary.toolInput ? { toolInput: summary.toolInput } : {}),
      ...(summary.lastAssistantMessage
        ? { lastAssistantMessage: summary.lastAssistantMessage }
        : {}),
      ...(state === 'done' && summary.attentionTurnAt !== undefined
        ? { attentionTurnAt: summary.attentionTurnAt }
        : {}),
      receivedAt: observedAt,
      // Child-held work needs a live observation clock; the stopped main-agent journal would make it expire.
      evidenceObservedAt: isAgentStatusHeldOpenByChildWork({ state, mainAgent })
        ? observedAt
        : summary.updatedAt,
      // Monitoring becoming a real turn must restart the clock even if state remains working.
      stateStartedAt:
        structuredAgentSessionRowStateStartedAt({ state, mainAgent }, summary) ??
        (priorStatus?.state === state && priorStatus.workingMode === workingMode
          ? priorStatus.stateStartedAt
          : summary.updatedAt),
      observation: {
        origin: 'structured',
        kind: 'transition',
        authorityId: snapshot.epoch,
        incarnation: 0,
        revision: snapshot.revision + 1,
        observedAt: summary.updatedAt
      }
    }
    const publication = this.parts.canonicalStatus.store.applyMutation({
      parent: { subject: parsed, status, firstObservedAt: previous?.firstObservedAt ?? Date.now() }
    })
    if (!publication) {
      return
    }
    this.parts.canonicalStatus.list(paneKey, parsed)
    const committed = this.parts.canonicalStatus.store.getParent(parsed)?.status
    if (!committed) {
      throw new Error('Committed structured status is missing')
    }
    const after = structuredStatusLegacyEvent(committed)
    this.parts.commits.commit(priorStatus && structuredStatusLegacyEvent(priorStatus), after)
    this.parts.publisher.publish(after)
  }

  /** Only the owning feed can forget a structured row; pane cleanup cannot. */
  drop(subject: AgentStatusStructuredSessionSubject): void {
    const parsed = parseAgentStatusSubject(subject)
    if (!parsed || parsed.kind !== 'structured-session') {
      throw new Error('Structured status removal requires its exact owner subject')
    }
    const previous = this.parts.canonicalStatus.store.getParent(parsed)
    if (!previous) {
      return
    }
    const publication = this.parts.canonicalStatus.store.applyMutation({
      removeParent: parsed
    })
    if (!publication) {
      return
    }
    if (previous.status) {
      this.dropRow(parsed, previous.status)
    }
  }

  private dropRow(
    subject: AgentStatusStructuredSessionSubject,
    previous: AgentStatusIpcPayload
  ): void {
    const key = serializeAgentStatusSubject(subject)
    this.parts.canonicalStatus.listingOrder.delete(key)
    const subjects = this.parts.canonicalStatus.subjectsByPane.get(previous.paneKey)
    subjects?.delete(key)
    if (subjects?.size === 0) {
      this.parts.canonicalStatus.subjectsByPane.delete(previous.paneKey)
    }
    this.parts.commits.commit(structuredStatusLegacyEvent(previous), undefined)
    this.parts.subscribers.drops.emit(previous.paneKey)
  }
}
