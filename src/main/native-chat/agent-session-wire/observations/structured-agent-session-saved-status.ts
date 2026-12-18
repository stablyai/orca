import { isAgentSessionInteractionMode } from '../../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import type {
  StructuredAgentSessionStatusPublisher,
  StructuredAgentSessionStatusSink
} from './structured-agent-session-status-ownership'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  AGENT_SESSION_TURN_PREVIEW_CHARS,
  type AgentSessionLastTurn
} from '../../../../shared/agent-session/lifecycle/records/agent-session-last-turn'
import type { AgentSessionEditedFile } from '../../../../shared/agent-session/lifecycle/records/agent-session-edited-files'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import { readAgentSessionEditedFiles } from '../../../runtime/agent-session/records/agent-session-workspace-attention'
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
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import { quietBotResultText } from '../../../../shared/bot-quiet-result'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'

export function savedStructuredAgentSessionStatus(
  record: AgentSessionConversationView,
  markerAt?: number,
  botSession = false,
  editedFilesOverride?: AgentSessionEditedFile[]
): AgentSessionStatusSummary {
  const turn = record.lastTurn
  const at = turn?.at ?? markerAt
  const outcome =
    turn?.state === 'open' || (!turn && markerAt !== undefined) ? 'cancellation' : turn?.outcome
  const model = normalizeOptionalField(record.options?.model, AGENT_MODEL_MAX_LENGTH)
  const interactionMode = record.options?.interactionMode
  const launchDirectory = agentSessionPinnedLaunchDirectory(record)
  const reply = turn?.reply && (botSession ? quietBotResultText(turn.reply).trim() : turn.reply)
  const editedFiles = editedFilesOverride ?? record.editedFiles
  return {
    sessionId: record.sessionId,
    workspaceId: record.location.workspaceId,
    agent: record.provider,
    status: turn || markerAt !== undefined ? 'idle' : null,
    latestPrompt: turn?.prompt ?? '',
    runtimePermission: null,
    ...(reply ? { lastAssistantMessage: reply } : {}),
    ...(outcome ? { turnOutcome: outcome } : {}),
    ...(at !== undefined ? { statusStartedAt: at } : {}),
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
    ...(editedFiles?.length ? { editedFiles } : {}),
    updatedAt: at ?? record.createdAt
  }
}

function savedTurnEdge(
  turn: AgentSessionLastTurn | undefined,
  editedFiles: readonly AgentSessionEditedFile[] | undefined
): string | null {
  const editedKey = editedFiles?.length ? editedFiles : undefined
  if (!turn && !editedKey) {
    return null
  }
  return JSON.stringify([turn?.state, turn?.outcome, turn?.at, editedKey])
}

/** Only turn edges write; streamed prose and synthetic startup rows never reach this observer.
 *  The saved record is the dedupe baseline, so nothing outlives a write in flight. */
export class StructuredAgentSessionSavedStatus {
  private readonly queued = new Map<string, { edge: string | null }>()
  private readonly pending = new Set<Promise<void>>()

  constructor(
    private readonly deps: () => Pick<StructuredAgentSessionHostDeps, 'store' | 'logger'>
  ) {}

  observe = (summary: AgentSessionStatusSummary): void => {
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
            ...(outcome ? { outcome } : {}),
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
    const editedFiles = summary.editedFiles?.length ? summary.editedFiles : []
    const edge = savedTurnEdge(lastTurn, editedFiles)
    const latest = this.queued.get(sessionId)
    const savedRecord = latest ? undefined : this.deps().store.getRecord(sessionId)
    const baseline = latest
      ? latest.edge
      : savedTurnEdge(savedRecord?.lastTurn, savedRecord?.editedFiles)
    if (baseline === edge) {
      return
    }
    const entry = { edge }
    this.queued.set(sessionId, entry)
    const write = this.deps()
      .store.updateRecord(sessionId, { kind: 'last-turn', lastTurn, editedFiles })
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
  markerAt?: number,
  editedFilesOverride?: AgentSessionEditedFile[]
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
    summary: AgentSessionStatusSummary,
    location: AgentSessionExecutionLocation,
    publisher?: StructuredAgentSessionStatusPublisher
  ) => void,
  broadcast: (event: AgentSessionStatusEvent) => void
): SavedStructuredStatusGroup {
  const publish = (
    record: AgentSessionConversationView,
    markerAt?: number,
    publisher?: StructuredAgentSessionStatusPublisher,
    editedFilesOverride?: AgentSessionEditedFile[]
  ): void => {
    const deps = readDeps()
    if (deps.sessions.has(record.sessionId) || published.has(record.sessionId)) {
      return
    }
    const summary = savedStructuredAgentSessionStatus(
      record,
      markerAt,
      deps.isBotHome?.(record.location.workspaceId) === true ||
        isBotGroupMemberSession(record.sessionId),
      editedFilesOverride
    )
    published.set(record.sessionId, { summary, firstInputSubmissionKey: null })
    if (summary.status !== null) {
      sink(summary, record.location, publisher)
    }
    broadcast({ type: 'status', session: summary })
  }
  return (visit) => {
    const statusSink = readDeps().statusSink?.()
    const run = (publisher?: StructuredAgentSessionStatusPublisher): void =>
      visit((record, markerAt, editedFilesOverride) =>
        publish(record, markerAt, publisher, editedFilesOverride)
      )
    if (statusSink?.withSavedStatusGroup) {
      statusSink.withSavedStatusGroup(run)
    } else {
      run(statusSink)
    }
  }
}

export async function seedSavedStructuredSessionTabs(
  deps: Pick<StructuredAgentSessionHostDeps, 'logger' | 'recoveryCapsule' | 'now'> &
    Partial<Pick<StructuredAgentSessionHostDeps, 'journalDatabase'>> & {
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
  // Backfill edited files from the journal for visible sessions persisted before this field existed.
  const backfilledEditedFiles = new Map<string, AgentSessionEditedFile[]>()
  const journalDatabase = deps.journalDatabase
  if (journalDatabase) {
    const toBackfill = targets.filter((id) => {
      if (!deps.store.isSessionTabVisible(id)) {
        return false
      }
      const record = deps.store.getConversation(id)
      return record !== null && record.editedFiles === undefined && record.lastTurn !== undefined
    })
    if (toBackfill.length > 0) {
      await Promise.all(
        toBackfill.map(async (id) => {
          try {
            const files = await readAgentSessionEditedFiles(journalDatabase, id)
            if (files?.length) {
              backfilledEditedFiles.set(id, files)
            }
          } catch {
            // Optional sidebar hint: never delay or break tab restoration.
          }
        })
      )
    }
  }
  publishGroup((publish) => {
    for (const id of targets) {
      const record = deps.store.getConversation(id)
      if (record && deps.store.isSessionTabVisible(id)) {
        publish(record, markers.get(id), backfilledEditedFiles.get(id))
      }
    }
  })
}
