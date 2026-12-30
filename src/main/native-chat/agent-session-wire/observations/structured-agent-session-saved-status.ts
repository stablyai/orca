import { isAgentSessionInteractionMode } from '../../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import type {
  StructuredAgentSessionSinkStatus,
  StructuredAgentSessionStatusPublisher,
  StructuredAgentSessionStatusSink
} from './structured-agent-session-status-ownership'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  AGENT_SESSION_TURN_PREVIEW_CHARS,
  type AgentSessionLastTurn
} from '../../../../shared/agent-session/lifecycle/records/agent-session-last-turn'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { StatusPublication } from './structured-agent-session-status-feed-deps'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import {
  structuredSummaryConversationNaming,
  structuredSummaryHostProgram
} from './structured-agent-session-status-summary'
import { agentSessionPinnedLaunchDirectory } from '../../../runtime/agent-session/records/agent-session-record-launch-directory'
import {
  normalizeOptionalField,
  AGENT_MODEL_MAX_LENGTH
} from '../../../../shared/agent-status/contracts/agent-status-field-normalization'

import { isAgentChatPermissionMode } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { isBotGroupMemberSession } from '../../../../shared/bots/groups/bot-group'
import { quietBotResultText } from '../../../../shared/bot-quiet-result'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'

export function savedStructuredAgentSessionStatus(
  record: AgentSessionConversationView,
  markerAt?: number,
  botSession = false
): AgentSessionStatusSummary {
  const turn = record.lastTurn
  const at = turn?.at ?? markerAt
  const outcome =
    turn?.state === 'open' || (!turn && markerAt !== undefined) ? 'cancellation' : turn?.outcome
  const model = normalizeOptionalField(record.options?.model, AGENT_MODEL_MAX_LENGTH)
  const interactionMode = record.options?.interactionMode
  const launchDirectory = agentSessionPinnedLaunchDirectory(record)
  const reply = turn?.reply && (botSession ? quietBotResultText(turn.reply).trim() : turn.reply)
  return {
    sessionId: record.sessionId,
    workspaceId: record.location.workspaceId,
    agent: record.provider,
    status: turn || markerAt !== undefined ? 'idle' : null,
    latestPrompt: turn?.prompt ?? '',
    runtimePermission: null,
    ...(reply ? { lastAssistantMessage: reply } : {}),
    ...(outcome ? { turnOutcome: outcome } : {}),
    ...(outcome === 'interruption' && turn?.interruptedTurnKey
      ? { interruptedTurnKey: turn.interruptedTurnKey }
      : {}),
    ...(at !== undefined ? { statusStartedAt: at } : {}),
    ...(turn?.attentionTurnAt !== undefined ? { attentionTurnAt: turn.attentionTurnAt } : {}),
    ...(model ? { model } : {}),
    ...(isAgentSessionInteractionMode(interactionMode) ? { interactionMode } : {}),
    ...(record.stagedTargetSelection
      ? { stagedTargetSelection: record.stagedTargetSelection }
      : {}),
    ...(isAgentChatPermissionMode(record.permissionMode)
      ? { permissionMode: record.permissionMode }
      : {}),
    ...(launchDirectory ? { launchDirectory } : {}),
    ...structuredSummaryHostProgram(record),
    ...structuredSummaryConversationNaming(record, undefined),
    ...(typeof record.sleptAt === 'number' ? { sleptAt: record.sleptAt } : {}),
    updatedAt: at ?? record.createdAt
  }
}

function savedTurnEdge(turn: AgentSessionLastTurn | undefined): string | null {
  if (!turn) {
    return null
  }
  // An absent limit and a limit with an unknown reset (null) must remain distinct.
  return JSON.stringify({
    state: turn.state,
    outcome: turn.outcome,
    at: turn.at,
    interruptedTurnKey: turn.interruptedTurnKey,
    attentionTurnAt: turn.attentionTurnAt,
    personSentAt: turn.personSentAt,
    usageLimitResetsAt: turn.usageLimitResetsAt
  })
}

/** Only turn edges and a person's messages write; streamed prose and synthetic startup rows never reach this observer.
 *  The saved record is the dedupe baseline, so nothing outlives a write in flight. */
export class StructuredAgentSessionSavedStatus {
  private readonly queued = new Map<string, { edge: string | null }>()
  private readonly pending = new Set<Promise<void>>()

  constructor(
    private readonly deps: () => Pick<StructuredAgentSessionHostDeps, 'store' | 'logger'>
  ) {}

  observe = (summary: StructuredAgentSessionSinkStatus): void => {
    const { sessionId } = summary
    const state =
      summary.status === 'working' || summary.status === 'attention' ? 'open' : 'settled'
    const outcome = state === 'settled' ? summary.turnOutcome : undefined
    const at = summary.statusStartedAt
    // Clearing or rewinding to an empty conversation removes the previous turn.
    if (at === undefined && state === 'open') {
      return
    }
    const lastTurn: AgentSessionLastTurn | undefined =
      at === undefined
        ? undefined
        : {
            state,
            at,
            ...(summary.attentionTurnAt !== undefined
              ? { attentionTurnAt: summary.attentionTurnAt }
              : {}),
            ...(summary.personSentAt && Number.isSafeInteger(summary.personSentAt)
              ? { personSentAt: summary.personSentAt }
              : {}),
            ...(outcome ? { outcome } : {}),
            ...(outcome === 'interruption' && summary.interruptedTurnKey
              ? { interruptedTurnKey: summary.interruptedTurnKey }
              : {}),
            ...(outcome === 'failure' && summary.turnUsageLimitResetsAt !== undefined
              ? { usageLimitResetsAt: summary.turnUsageLimitResetsAt }
              : {}),
            prompt: sliceAtCodeUnitLimit(summary.latestPrompt, AGENT_SESSION_TURN_PREVIEW_CHARS),
            ...(summary.lastAssistantMessage
              ? {
                  reply: sliceAtCodeUnitLimit(
                    summary.lastAssistantMessage,
                    AGENT_SESSION_TURN_PREVIEW_CHARS
                  )
                }
              : {})
          }
    const edge = savedTurnEdge(lastTurn)
    const latest = this.queued.get(sessionId)
    const baseline = latest
      ? latest.edge
      : savedTurnEdge(this.deps().store.getRecord(sessionId)?.lastTurn)
    if (baseline === edge) {
      return
    }
    const entry = { edge }
    this.queued.set(sessionId, entry)
    const write = this.deps()
      .store.updateRecord(sessionId, { kind: 'last-turn', lastTurn })
      .then(
        () => {},
        (error: unknown) => {
          this.deps().logger.warn('saving chat status failed', {
            scope: 'saved-status',
            sessionId,
            error
          })
        }
      )
    this.pending.add(write)
    void write.finally(() => {
      this.pending.delete(write)
      // A later queued write still owns the baseline; a failure falls back to the saved row and retries.
      if (this.queued.get(sessionId) === entry) {
        this.queued.delete(sessionId)
      }
    })
  }

  async drain(): Promise<void> {
    while (this.pending.size) {
      await Promise.all(this.pending)
    }
  }
}

export type SavedStructuredStatusPublisher = (
  record: AgentSessionConversationView,
  markerAt?: number
) => void
export type SavedStructuredStatusGroup = (
  visit: (publish: SavedStructuredStatusPublisher) => void
) => void

export function createSavedStructuredStatusGroup(
  readDeps: () => {
    sessions: ReadonlyMap<string, unknown>
    statusSink?: () => StructuredAgentSessionStatusSink | undefined
    isBotHome?: (workspaceId: string) => boolean
  },
  published: Map<string, StatusPublication>,
  sink: (
    summary: StructuredAgentSessionSinkStatus,
    location: AgentSessionExecutionLocation,
    publisher?: StructuredAgentSessionStatusPublisher
  ) => void,
  broadcast: (event: AgentSessionStatusEvent) => void
): SavedStructuredStatusGroup {
  const publish = (
    record: AgentSessionConversationView,
    markerAt?: number,
    publisher?: StructuredAgentSessionStatusPublisher
  ): void => {
    const deps = readDeps()
    if (deps.sessions.has(record.sessionId) || published.has(record.sessionId)) {
      return
    }
    const summary = savedStructuredAgentSessionStatus(
      record,
      markerAt,
      deps.isBotHome?.(record.location.workspaceId) === true ||
        isBotGroupMemberSession(record.sessionId)
    )
    const turnUsageLimitResetsAt =
      summary.turnOutcome === 'failure' ? record.lastTurn?.usageLimitResetsAt : undefined
    published.set(record.sessionId, {
      summary,
      turnUsageLimitResetsAt,
      firstInputSubmissionKey: null
    })
    if (summary.status !== null) {
      sink(
        turnUsageLimitResetsAt === undefined ? summary : { ...summary, turnUsageLimitResetsAt },
        record.location,
        publisher
      )
    }
    broadcast({ type: 'status', session: summary })
  }
  return (visit) => {
    const statusSink = readDeps().statusSink?.()
    const run = (publisher?: StructuredAgentSessionStatusPublisher): void =>
      visit((record, markerAt) => publish(record, markerAt, publisher))
    if (statusSink?.withSavedStatusGroup) {
      statusSink.withSavedStatusGroup(run)
    } else {
      run(statusSink)
    }
  }
}

export async function seedSavedStructuredSessionTabs(
  deps: Pick<StructuredAgentSessionHostDeps, 'logger' | 'recoveryCapsule' | 'now'> & {
    store: Pick<
      AgentSessionRecordStore,
      'listVisibleSessionIds' | 'isSessionTabVisible' | 'getConversation'
    >
  },
  ids: readonly string[] | undefined,
  publishGroup: SavedStructuredStatusGroup,
  recover: (ids: readonly string[]) => Promise<void>
): Promise<void> {
  const targets = ids ?? deps.store.listVisibleSessionIds()
  await recover(targets)
  const markers = new Map<string, number>()
  try {
    const capsule = deps.recoveryCapsule
    const now = deps.now?.() ?? Date.now()
    const [pending, failed] = await Promise.all([capsule?.list(now), capsule?.listFailed(now)])
    for (const marker of [...(pending ?? []), ...(failed ?? []).map((entry) => entry.marker)]) {
      markers.set(marker.sessionId, marker.recordedAt)
    }
  } catch (error) {
    deps.logger.warn('reading saved chat recovery status failed', { scope: 'saved-status', error })
  }
  publishGroup((publish) => {
    for (const id of targets) {
      const record = deps.store.getConversation(id)
      if (record && deps.store.isSessionTabVisible(id)) {
        publish(record, markers.get(id))
      }
    }
  })
}
