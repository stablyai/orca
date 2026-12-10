// Budgeted live parent-conversation context sync for docked side-panel chats.
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import {
  buildStructuredAgentSessionProviderHandoffText,
  hasProviderHandoffBeenConsumed,
  withProviderHandoffContext
} from './structured-agent-session-provider-handoff'
import { projectStructuredAgentSessionMessages } from '../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { buildAgentSessionHandoffContext } from '../../../../shared/native-chat/transcript/agent-session-handoff-context'
import { projectSavedChatContextItems } from '../../conversation-context/agent-session-saved-prompt-text'
import {
  readMissingContinuedExcerpts,
  withContinuedTranscriptHead
} from '../../conversation-context/agent-session-continued-transcript'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'

const INITIAL_PREAMBLE =
  '[Read-only side chat synced with the parent main conversation. Never edit, create, or delete files or run mutating commands — this side chat shares the main conversation’s working tree. Inspect code, explain concepts, or propose snippets in text only, and respond directly to the user’s side question below.]'

const DELTA_PREAMBLE =
  '[New updates from the parent main conversation since your last side-panel reply. Keep this side chat read-only (never edit files or modify workspace state) and respond directly to the user’s side question below.]'

const READ_ONLY_EMPTY_PREAMBLE =
  '[Read-only side chat sharing the parent conversation’s working tree. Never edit, create, or delete files or run mutating commands — inspect code, explain concepts, or propose snippets in text only.]'

const SIDE_PANEL_CONTEXT_CLOSER =
  '[End of parent conversation context. Respond to the user’s side question below.]'

const PARENT_WORKING_NOTE =
  '(Note: the parent main conversation is currently running an in-progress turn.)'

/** Cap SQLite reads so large parent chats stay O(1) when syncing side panels. */
const SIDE_PANEL_SYNC_MAX_REPLY_BYTES = 64 * 1024
const SIDE_PANEL_SYNC_MAX_SCAN_ROWS = 128

export type SidePanelParentContextSync = {
  /** Null when only non-conversational rows advanced and no text needs to be prepended. */
  text: string | null
  cursor: AgentJournalCursor
  kind: 'initial' | 'delta' | 'noop'
}

export type SidePanelSyncHooks = {
  load: (sessionId: string) => Promise<SidePanelParentContextSync | null>
  commit: (sessionId: string, cursor: AgentJournalCursor) => Promise<void>
}

export type BoundSidePanelSyncHooks = {
  load: () => Promise<SidePanelParentContextSync | null>
  commit: (cursor: AgentJournalCursor) => Promise<void>
}

export function bindSidePanelSyncHooks(
  hooks: SidePanelSyncHooks | undefined,
  sessionId: string
): BoundSidePanelSyncHooks | undefined {
  if (!hooks) {
    return undefined
  }
  return {
    load: () => hooks.load(sessionId),
    commit: (cursor) => hooks.commit(sessionId, cursor)
  }
}

export function assertValidSidePanelCreateIntent(args: {
  sessionId: string
  sidePanelOf?: { parentSessionId: string }
  forkFrom?: unknown
  resumeFrom?: unknown
  tabId?: string
}): void {
  if (
    args.sidePanelOf &&
    (args.forkFrom ||
      args.resumeFrom ||
      args.tabId ||
      args.sidePanelOf.parentSessionId === args.sessionId)
  ) {
    throw agentSessionRefusalError('agent_session_operation_invalid', {
      reason: 'requestMalformed'
    })
  }
}

export function applyOutgoingHandoverContexts(
  base: AgentJournalMessageItem,
  sidePanelText: string | null | undefined,
  providerHandoffText: string | null
): AgentJournalMessageItem {
  const withSide = sidePanelText ? withProviderHandoffContext(base, sidePanelText) : base
  return providerHandoffText ? withProviderHandoffContext(withSide, providerHandoffText) : withSide
}

export async function loadHandoverContexts(args: {
  record:
    | {
        providerHandoff?: { contextRequired?: boolean }
        providerSwitchedAtFence?: number
        sidePanelOf?: { parentSessionId: string }
      }
    | null
    | undefined
  isCommand: boolean
  journal: Pick<AgentSessionJournal, 'reads'>
  clientMessageId: string
  fence: number
  clearProviderHandoff?: () => Promise<void>
  sidePanelSync?: BoundSidePanelSyncHooks
}): Promise<{
  providerHandoffPending: boolean
  providerHandoffText: string | null
  sidePanelSync: SidePanelParentContextSync | null
}> {
  const { record, isCommand, journal, clientMessageId, fence } = args
  let needsHandoff = record?.providerHandoff?.contextRequired === true && !isCommand
  if (
    needsHandoff &&
    record?.providerSwitchedAtFence !== undefined &&
    (await hasProviderHandoffBeenConsumed(
      journal,
      record.providerSwitchedAtFence,
      clientMessageId,
      fence
    ))
  ) {
    await args.clearProviderHandoff?.()
    needsHandoff = false
  }
  const providerHandoffText = needsHandoff
    ? await buildStructuredAgentSessionProviderHandoffText(journal, clientMessageId, fence)
    : null
  const sidePanelSync =
    record?.sidePanelOf && !isCommand && args.sidePanelSync ? await args.sidePanelSync.load() : null
  return { providerHandoffPending: needsHandoff, providerHandoffText, sidePanelSync }
}

export function sidePanelAttachOptions(
  sidePanelOf: { parentSessionId: string } | undefined
): { hostTab: false; sidePanelOf: { parentSessionId: string } } | Record<string, never> {
  return sidePanelOf ? { hostTab: false as const, sidePanelOf } : {}
}

/** Keep side-panel sessions strictly read-only (`ask`) so they never auto-edit the shared worktree. */
export function resolveSidePanelCreateOptions(
  sidePanelOf: { parentSessionId: string } | undefined,
  _explicitOptions: Readonly<Record<string, string>> | undefined,
  picked: Record<string, string> | undefined
): Record<string, string> | undefined {
  const mode = picked?.[AGENT_CHAT_PERMISSION_MODE_OPTION_ID]
  if (sidePanelOf && mode !== undefined && mode !== 'ask') {
    return { ...picked, [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: 'ask' }
  }
  return picked
}

/** Builds either an initial parent snapshot or only the incremental delta after `lastSyncedCursor`. */
export async function buildSidePanelParentContextDelta(args: {
  parentJournal: Pick<AgentSessionJournal, 'reads'>
  lastSyncedCursor?: AgentJournalCursor
  parentWorking?: boolean
  /** Sequence of the parent's in-flight turn item; keeps the saved cursor before it so streaming revisions re-sync on completion. */
  runningTurnSequence?: number
  maxReplyBytes?: number
  maxScanRows?: number
}): Promise<SidePanelParentContextSync | null> {
  const { parentJournal, lastSyncedCursor, parentWorking, runningTurnSequence } = args
  const currentCursor = await parentJournal.reads.cursor()
  const stableCursorFor = (cursor: AgentJournalCursor): AgentJournalCursor => {
    if (!parentWorking) {
      return cursor
    }
    if (runningTurnSequence !== undefined) {
      return { epoch: cursor.epoch, sequence: Math.max(0, runningTurnSequence - 1) }
    }
    return lastSyncedCursor && lastSyncedCursor.epoch === cursor.epoch
      ? lastSyncedCursor
      : { epoch: cursor.epoch, sequence: 0 }
  }
  if (
    !parentWorking &&
    lastSyncedCursor &&
    lastSyncedCursor.epoch === currentCursor.epoch &&
    lastSyncedCursor.sequence >= currentCursor.sequence
  ) {
    return null
  }
  const context = await parentJournal.reads.continuationContext({
    beforeFence: Number.MAX_SAFE_INTEGER,
    excludeSubmission: '',
    maxReplyBytes: args.maxReplyBytes ?? SIDE_PANEL_SYNC_MAX_REPLY_BYTES,
    excludeStatus: true,
    maxScanRows: args.maxScanRows ?? SIDE_PANEL_SYNC_MAX_SCAN_ROWS
  })
  const committedCursor = stableCursorFor(context.cursor)
  const isIncremental = Boolean(lastSyncedCursor && lastSyncedCursor.epoch === context.cursor.epoch)
  if (context.items.length === 0) {
    return isIncremental
      ? { text: null, cursor: committedCursor, kind: 'noop' }
      : { text: READ_ONLY_EMPTY_PREAMBLE, cursor: committedCursor, kind: 'initial' }
  }
  const items = [...context.items]
  for (const [partIndex, excerpt] of await readMissingContinuedExcerpts(
    context,
    parentJournal.reads
  )) {
    const { index } = context.continued[partIndex]
    items[index] = withContinuedTranscriptHead(items[index], () => excerpt)
  }
  const filteredItems = items.filter((item) => {
    if (
      item.body.kind === 'status' &&
      item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
    ) {
      return false
    }
    return isIncremental ? item.sequence > lastSyncedCursor!.sequence : true
  })
  if (filteredItems.length === 0) {
    return { text: null, cursor: committedCursor, kind: 'noop' }
  }
  const messages = projectStructuredAgentSessionMessages(
    filteredItems,
    [],
    context.submissions,
    projectSavedChatContextItems
  )
  const excerpt = buildAgentSessionHandoffContext(messages).trim()
  if (!excerpt) {
    return { text: null, cursor: committedCursor, kind: 'noop' }
  }
  const preamble = isIncremental ? DELTA_PREAMBLE : INITIAL_PREAMBLE
  const parts = [preamble, excerpt]
  if (parentWorking) {
    parts.push(PARENT_WORKING_NOTE)
  }
  parts.push(SIDE_PANEL_CONTEXT_CLOSER)
  return {
    text: parts.join('\n\n'),
    cursor: committedCursor,
    kind: isIncremental ? 'delta' : 'initial'
  }
}

export function createHostSidePanelContextHooks(args: {
  deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'logger'>
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  openConversation: (sessionId: string) => Promise<StructuredAgentSessionHostSession | null>
}): SidePanelSyncHooks {
  return {
    load: async (sessionId: string): Promise<SidePanelParentContextSync | null> => {
      const record = args.deps.store.getRecord(sessionId)
      const sidePanelOf = record?.sidePanelOf
      if (!sidePanelOf || !args.deps.store.getRecord(sidePanelOf.parentSessionId)) {
        return null
      }
      const parentId = sidePanelOf.parentSessionId
      const parentSession =
        args.sessions.get(parentId) ??
        (await args.serialize(
          parentId,
          async () => args.sessions.get(parentId) ?? (await args.openConversation(parentId))
        ))
      if (!parentSession) {
        return null
      }
      const runningTurn = await parentSession.journal.reads.runningTurn({ root: true })
      return buildSidePanelParentContextDelta({
        parentJournal: parentSession.journal,
        lastSyncedCursor: sidePanelOf.syncedCursor,
        parentWorking: Boolean(runningTurn),
        runningTurnSequence: runningTurn?.item.sequence
      })
    },
    commit: async (sessionId: string, cursor: AgentJournalCursor): Promise<void> => {
      try {
        await args.deps.store.commitOperationReceipt(
          args.deps.store.conversationReceipts.sidePanelSync(sessionId, cursor)
        )
      } catch (error) {
        args.deps.logger.warn('failed to persist side panel sync cursor', {
          scope: 'side-panel-sync',
          sessionId,
          error
        })
      }
    }
  }
}
