import { codexHistoryMutation, projectCodexHistoryItem } from './codex-history-projection'
import { isDeepStrictEqual } from 'node:util'
import { CodexSubagentExecutions } from '../../structured/background-work/codex-subagent-executions'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads-types'
import { createJournalHistoryItems } from '../../../native-chat/agent-session-journal/history/journal-history-items'
import * as helperRows from './codex-history-helper-import'
import type { CodexThreadItem } from '../../structured/items/codex-thread-item-identity'
import { historyTurnIdentity, readCodexHistoryItems } from './codex-history-item-keys'
import { continuedOutsideRecordId } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import {
  terminalHistoryStatus,
  type CodexHistoryObservedTurn,
  type HistoryAnchor
} from './codex-history-source-facts'
import {
  codexHistoryTurnOpener,
  skipsDelegatedPrompt,
  skipsUnavailableImagePrompt
} from './codex-history-turn-opener'
import { createCodexHistoryTurnBatch } from './codex-history-turn-batch'
import { createCodexHistoryObservations } from './codex-history-observations'
import { withSavedTurnTiming } from './codex-history-workspace'
import {
  CODEX_RESTORE_MAX_BYTES,
  historicalTurnLifecycle
} from '../../structured/journal/codex-structured-journal-translation-restore'
import { agentJournalTurnBody as codexTurnLifecycleBody } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { codexRefusedPromptIdentity } from '../../structured/journal/codex-frame-row-write'
import { reviseCodexTurnRow } from '../../structured/journal/codex-structured-journal-translation-turns'
import { codexCompactionKey } from '../../structured/journal/codex-structured-journal-compactions'
import { readCodexSubagentAnnouncements } from '../../structured/background-work/codex-subagent-activity'
import {
  endedJournalReasoning,
  withJournalReasoningLifecycle
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-reasoning-row'

/** Reconcile each completed source group before unique projection into one checked transaction. */
export function createCodexHistoryImportPlan(input: {
  sessionId: string
  threadId: string
  turnThreads?: ReadonlyMap<string, string>
  unfinishedImport?: string
  epoch: string
  signal?: AbortSignal
  reads: Pick<JournalSqlReads, 'historyItems' | 'codexReplies'>
  subagentExecutions?: CodexSubagentExecutions
  nativePromptKeys: Pick<ReadonlySet<string>, 'has'>
  outsideNotice?: AgentJournalItemBody
  /** The server kept running: a turn still in progress stays running. */
  liveTurns?: boolean
  /** A helper's thread: its rows carry its linkage, and it writes no turn rows. */
  helper?: helperRows.CodexHistoryHelper
  /** Each spawn a turn announces, with the thread that announced it (a helper's real parent). */
  onSpawn?: (childThreadId: string, turnId: string, item: CodexThreadItem) => void
  onSplit?: () => void
  check: () => void
}) {
  const { helper } = input
  const journal = createJournalHistoryItems()
  const helpers = new CodexSubagentExecutions()
  const helperIds = new Map<string, string | null>()
  const adopt = new Map<string, string>()
  const batch = createCodexHistoryTurnBatch(input, adopt)
  let helperSettled: boolean | undefined
  let helperBytes = 0,
    outsideNoted = false
  const observations = createCodexHistoryObservations({
    ...input,
    journal,
    retainedHelperBytes: () => helperBytes
  })
  const threadFor = (turnId: string): string => input.turnThreads?.get(turnId) ?? input.threadId
  const refusedOpener = (
    turn: CodexHistoryObservedTurn,
    turnThreadId: string
  ): HistoryAnchor | null => {
    const saved = turn.saved?.body
    if (turn.items.size || saved?.kind !== 'turn' || saved.state !== 'running') {
      return null
    }
    const key = agentJournalItemKey(codexRefusedPromptIdentity(turnThreadId, turn.id))
    const refusal = journal.item(key)
    return refusal?.body.kind === 'status' ? { key, saved: refusal } : null
  }
  const completeTurn = () => {
    input.check()
    const turn = observations.group
    if (helper && turn) {
      helperSettled = helperSettled !== false && terminalHistoryStatus(turn.reported)
    }
    if (!turn || turn.hidden) {
      return observations.release()
    }
    const turnThreadId = threadFor(turn.id)
    const identity = historyTurnIdentity({ ...input, threadId: turnThreadId }, turn.id)
    const helperScope = helper?.turnScope(turn.source.startedAt)
    const scope: AgentJournalTurnScope = helperScope ?? { kind: 'turn', turnItemId: turn.key }
    const live = input.liveTurns === true && turn.reported === 'inProgress'
    const lifecycle = historicalTurnLifecycle(turnThreadId, turn.source, live)
    if (!lifecycle) {
      return observations.release()
    }
    const dependencies = new Map<string, HistoryAnchor>()
    const require = (row: HistoryAnchor) =>
      dependencies.set(JSON.stringify([row.key, row.saved.itemId, row.saved.revision]), row)
    const spawned = helper ? null : new Set<string>()
    let compacted = false
    const outside =
      input.unfinishedImport !== turn.id &&
      (![...turn.items.values()].some(({ native }) => native) ||
        [...turn.items.values()].some(({ item, native }) => item.type === 'userMessage' && !native))
    const append = (
      identity: AgentJournalItemIdentity,
      given: AgentJournalItemBody,
      scope: AgentJournalTurnScope,
      saved: AgentJournalRenderItem | null,
      source?: CodexThreadItem
    ): boolean => {
      const key = agentJournalItemKey(identity)
      const command = source?.type === 'commandExecution'
      const body = helperRows.historyBody(given, saved, turn.id, helper, source, adopt)
      if (body.kind === 'turn' && !spawned?.size && body.codexSpawnedHelpers?.length === 0) {
        delete body.codexSpawnedHelpers
      }
      if (
        journal.presentationRemoved(key) ||
        (saved &&
          ((body.kind === 'message' && body.role === 'user') ||
            isDeepStrictEqual(saved.body, body)))
      ) {
        return false
      }
      const onlySpawnMetadata =
        saved?.body.kind === 'turn' &&
        body.kind === 'turn' &&
        isDeepStrictEqual(
          { ...saved.body, codexSpawnedHelpers: undefined },
          { ...body, codexSpawnedHelpers: undefined }
        )
      if (!outsideNoted && input.outsideNotice && outside && !onlySpawnMetadata) {
        outsideNoted = true
        const notice: AgentJournalItemIdentity = {
          provider: 'legacy',
          agent: 'codex',
          sessionId: input.sessionId,
          recordId: continuedOutsideRecordId(turn.id)
        }
        const savedNotice = journal.item(agentJournalItemKey(notice))
        append(notice, input.outsideNotice, AGENT_JOURNAL_THREAD_SCOPE, savedNotice)
      }
      input.check()
      const mutation = codexHistoryMutation(
        {
          turnScope: saved?.turnScope ?? scope,
          ...(helper ? helperRows.codexHelperRowLinkage(helper, turn.id, saved) : {})
        },
        identity,
        body,
        source
      )
      batch.append(key, mutation, saved, command)
      return true
    }
    for (const { item, anchors } of turn.items.values()) {
      for (const announcement of readCodexSubagentAnnouncements(item, turnThreadId)) {
        input.check()
        if (announcement.spawned) {
          input.onSpawn?.(announcement.agentThreadId, turn.id, item)
          spawned?.add(announcement.agentThreadId)
        }
        const old = helpers.label(announcement.agentThreadId)
        helpers.register(announcement.agentThreadId, announcement.label)
        const label = helpers.label(announcement.agentThreadId)
        helperBytes +=
          Buffer.byteLength(label ?? '') -
          Buffer.byteLength(old ?? '') +
          (helperIds.has(announcement.agentThreadId)
            ? 0
            : Buffer.byteLength(announcement.agentThreadId) + 32)
        if (helperBytes + observations.bytes > CODEX_RESTORE_MAX_BYTES) {
          throw new Error('history-workspace-too-large')
        }
        if (helperIds.get(announcement.agentThreadId) !== label) {
          batch.register(announcement.agentThreadId, label)
        }
        helperIds.set(announcement.agentThreadId, label)
        for (const anchor of anchors) {
          require(anchor)
        }
        if (turn.saved) {
          require({ key: agentJournalItemKey(identity), saved: turn.saved })
        }
      }
    }
    // A helper's turns have no rows of their own: only its items are written.
    if (!helper) {
      const opener = codexHistoryTurnOpener(turn, journal)
      if (opener) {
        lifecycle.userItemId = opener
      } else {
        delete lifecycle.userItemId
      }
      const saved =
        turn.saved?.body.kind === 'turn' ? turn.saved.body.codexSpawnedHelpers : undefined
      if (spawned?.size) {
        const children = new Map(saved?.map(({ id, label }) => [id, label]))
        for (const id of spawned) {
          children.set(id, helperIds.get(id) ?? children.get(id) ?? null)
        }
        lifecycle.codexSpawnedHelpers = Array.from(children, ([id, label]) => ({ id, label }))
      } else if (saved) {
        lifecycle.codexSpawnedHelpers = saved
      }
      const body = codexTurnLifecycleBody(lifecycle)
      withSavedTurnTiming(body, turn.saved?.body)
      const refusal = body.outcome === 'success' ? refusedOpener(turn, turnThreadId) : null
      if (refusal) {
        require(refusal)
        body.outcome = 'failure'
      }
      const lifecycleChanged = append(
        identity,
        reviseCodexTurnRow(journal, identity, body),
        AGENT_JOURNAL_THREAD_SCOPE,
        turn.saved
      )
      if (lifecycleChanged && body.userItemId) {
        const savedUser = journal.item(body.userItemId)
        if (savedUser) {
          require({ key: body.userItemId, saved: savedUser })
        }
      }
    }
    for (const observation of turn.items.values()) {
      input.check()
      if (
        observation.native ||
        skipsDelegatedPrompt(turn, observation) ||
        skipsUnavailableImagePrompt(turn, observation)
      ) {
        continue
      }
      const item = observation.item
      let translated: AgentJournalItemBody | null
      let chosenIdentity = observation.identity,
        saved = observation.saved
      if (item.type === 'contextCompaction') {
        if (compacted) {
          continue
        }
        compacted = true
        chosenIdentity = {
          provider: 'orca',
          clientMessageId: `codex-compaction:${codexCompactionKey(turnThreadId, turn.id)}`
        }
        saved = journal.item(agentJournalItemKey(chosenIdentity))
        translated = projectCodexHistoryItem(item, saved)
      } else if (item.type === 'subAgentActivity' || (helper && item.type === 'userMessage')) {
        // A helper's prompt is its parent's message, never a row of its own (as live).
        continue
      } else {
        translated = projectCodexHistoryItem(
          item,
          saved,
          false,
          (id) => helpers.label(id) ?? input.subagentExecutions?.label(id) ?? null,
          turn.id
        )
      }
      if (helper && translated?.kind === 'tool-call' && translated.state === 'running') {
        helperSettled = false
      }
      if (!translated) {
        continue
      }
      if (
        append(
          chosenIdentity,
          withJournalReasoningLifecycle(translated, endedJournalReasoning()),
          scope,
          saved,
          item
        )
      ) {
        if (turn.saved) {
          require({ key: agentJournalItemKey(identity), saved: turn.saved })
        }
        for (const anchor of observation.anchors) {
          require(anchor)
        }
        if (observation.parent) {
          const parent = turn.items.get(observation.parent)
          if (parent?.saved) {
            require({ key: agentJournalItemKey(parent.identity), saved: parent.saved })
          }
        }
      }
    }
    observations.release()
    batch.completeTurn(turn.id, dependencies)
  }
  return {
    async restore(turn: Record<string, unknown>, following?: Record<string, unknown>) {
      if (observations.group && observations.group.id !== turn.id) {
        this.completeTurn()
      }
      const turnThreadId = threadFor(String(turn.id))
      const shifted = await readCodexHistoryItems(
        { ...input, threadId: turnThreadId },
        turn,
        journal
      )
      await observations.restore(turn, shifted, following?.id === turn.id, turnThreadId)
    },
    completeTurn: () => {
      completeTurn()
      journal.clear()
    },
    finishCompleted: batch.finishCompleted,
    finish: async (cursor?: Parameters<typeof batch.finish>[0], assertCurrent?: () => void) => {
      completeTurn()
      return batch.finish(cursor, assertCurrent, helperSettled && !helper?.runningTools?.size)
    },
    dispose: () => {
      observations.release()
      journal.clear()
      helpers.clear()
      helperIds.clear()
      batch.clear()
    }
  }
}
