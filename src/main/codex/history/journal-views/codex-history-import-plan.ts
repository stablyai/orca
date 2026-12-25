import { projectCodexHistoryItem } from './codex-history-projection'
import { isDeepStrictEqual } from 'node:util'
import { CodexSubagentExecutions } from '../../structured/background-work/codex-subagent-executions'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { journalLifecycleItemMutation } from '../../../native-chat/agent-session-journal/writing/journal-lifecycle-mutation'
import type { JournalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads-types'
import { createJournalHistoryItems } from '../../../native-chat/agent-session-journal/history/journal-history-items'
import * as helperRows from './codex-history-helper-import'
import type { CodexThreadItem } from '../../structured/items/codex-thread-item-identity'
import { readCodexHistoryItems } from './codex-history-item-keys'
import {
  continuedOutsideRecordId,
  createHistoryCatchUpBatch
} from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { createCodexHistoryObservations } from './codex-history-observations'
import { withSavedTurnTiming, trackHelperCommands } from './codex-history-workspace'
import type { HistoryAnchor } from './codex-history-source-facts'
import {
  CODEX_RESTORE_MAX_BYTES,
  historicalTurnLifecycle
} from '../../structured/journal/codex-structured-journal-translation-restore'
import { agentJournalTurnBody as codexTurnLifecycleBody } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  codexTurnLifecycleIdentity,
  reviseCodexTurnRow
} from '../../structured/journal/codex-structured-journal-translation-turns'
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
  check: () => void
}) {
  const { helper } = input
  const batch = createHistoryCatchUpBatch(helper && 'latest')
  const commands = helper && trackHelperCommands(helper, input.reads)
  const journal = createJournalHistoryItems()
  const helpers = new CodexSubagentExecutions()
  const helperIds = new Map<string, string | null>()
  const turnIds: string[] = []
  const expected = new Set<string>()
  const adopt = new Map<string, string>()
  let helperBytes = 0,
    outsideNoted = false
  const observations = createCodexHistoryObservations({
    ...input,
    journal,
    retainedHelperBytes: () => helperBytes
  })
  const completeTurn = () => {
    input.check()
    const turn = observations.group
    if (!turn || turn.hidden) {
      return observations.release()
    }
    const identity = codexTurnLifecycleIdentity(input.sessionId, turn.id)
    const helperScope = helper?.turnScope(turn.source.startedAt)
    const scope: AgentJournalTurnScope = helperScope ?? { kind: 'turn', turnItemId: turn.key }
    const live = input.liveTurns === true && turn.reported === 'inProgress'
    const lifecycle = historicalTurnLifecycle(input.threadId, turn.source, live)
    if (!lifecycle) {
      return observations.release()
    }
    const dependencies = new Map<string, HistoryAnchor>()
    const writes = new Set<string>()
    const require = (row: HistoryAnchor) =>
      dependencies.set(JSON.stringify([row.key, row.saved.itemId, row.saved.revision]), row)
    let changed = false
    let compacted = false
    const outside =
      ![...turn.items.values()].some(({ native }) => native) ||
      [...turn.items.values()].some(({ item, native }) => item.type === 'userMessage' && !native)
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
      if (
        journal.presentationRemoved(key) ||
        (saved &&
          ((body.kind === 'message' && body.role === 'user') ||
            isDeepStrictEqual(saved.body, body)))
      ) {
        return false
      }
      if (!outsideNoted && input.outsideNotice && outside) {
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
      const mutation = journalLifecycleItemMutation(
        {
          turnScope: saved?.turnScope ?? scope,
          ...(helper ? helperRows.codexHelperRowLinkage(helper, turn.id, saved) : {})
        },
        identity,
        body
      )
      if (body.kind === 'message' && body.role === 'user') {
        mutation.echoOf = null
      }
      if (saved) {
        batch.revise(mutation, { canonicalItemId: saved.itemId, revision: saved.revision })
        expected.add(JSON.stringify([key, saved.itemId, saved.revision]))
      } else {
        commands?.add(key, mutation, command)
        batch.push(mutation)
      }
      writes.add(key)
      changed = true
      return true
    }
    for (const { item, anchors } of turn.items.values()) {
      for (const announcement of readCodexSubagentAnnouncements(item, input.threadId)) {
        input.check()
        if (announcement.spawned) {
          input.onSpawn?.(announcement.agentThreadId, turn.id, item)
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
      const prompt = [...turn.items.values()].find(({ item }) => item.type === 'userMessage')
      if (prompt) {
        lifecycle.userItemId =
          prompt.native ?? journal.canonicalItemId(agentJournalItemKey(prompt.identity))
      } else {
        delete lifecycle.userItemId
      }
      const body = codexTurnLifecycleBody(lifecycle)
      withSavedTurnTiming(body, turn.saved?.body)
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
      if (observation.native) {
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
          clientMessageId: `codex-compaction:${codexCompactionKey(input.threadId, turn.id)}`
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
      if (!translated || (!saved && helper?.partial && translated.kind === 'message')) {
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
    for (const [checked, anchor] of dependencies) {
      if (!writes.has(anchor.key) && !expected.has(checked)) {
        batch.expectItem(anchor.key, {
          canonicalItemId: anchor.saved.itemId,
          revision: anchor.saved.revision
        })
        expected.add(checked)
      }
    }
    if (changed) {
      turnIds.push(turn.id)
    }
    observations.release()
  }
  return {
    restore: async (turn: Record<string, unknown>) => {
      const shifted = await readCodexHistoryItems(input, turn, journal)
      observations.restore(turn, shifted)
    },
    completeTurn: () => {
      completeTurn()
      journal.clear()
    },
    finish: () => {
      completeTurn()
      commands?.validate()
      if (!batch.size && !helperIds.size && !adopt.size) {
        return null
      }
      // A helper has no turn row to revise: its content names the commit, so later adds aren't skipped.
      const digestOf = [input.epoch, input.threadId, turnIds]
      const named = helper ? [...digestOf, batch.contentDigest()] : digestOf
      const toolTurns = adopt.size ? [...adopt] : undefined
      return { ...batch.finish('codex-history-import', named, toolTurns), turnIds }
    },
    discardHelpers: () => helperIds.clear(),
    restoreHelpers: () => {
      for (const [id, label] of helperIds) {
        input.subagentExecutions?.register(id, label)
      }
      helperIds.clear()
    },
    dispose: () => {
      observations.release()
      journal.clear()
      helpers.clear()
      expected.clear()
    }
  }
}
