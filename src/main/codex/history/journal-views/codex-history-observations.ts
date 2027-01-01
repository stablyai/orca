import type { CodexHistoryHelper } from './codex-history-helper-import'
import { resolveHistoryDependencies } from './codex-history-dependencies'
import { codexHistoryAddresses } from './codex-history-addresses'
import { savedTurnFacts, retainedSize } from './codex-history-workspace'
import { constrainSavedHistoryItem } from './codex-history-saved-constraints'
import { actionHint } from './codex-history-action-script'
import { capHistoryToolOutput, historySourceItem } from './codex-history-item-values'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { JournalHistoryItems } from '../../../native-chat/agent-session-journal/history/journal-history-items'
import {
  codexNonMessageIdentity,
  isCodexMessageItemType,
  readCodexThreadItem,
  type CodexThreadItem
} from '../../structured/items/codex-thread-item-identity'
import { historyTurnIdentity, importedMessageIdentity } from './codex-history-item-keys'
import {
  type HistoryAnchor,
  type CodexHistoryObservation,
  type CodexHistoryObservedTurn,
  compatibleHistoryStatus,
  compatibleHistoryInvocation,
  historyInvocationFields,
  historyItemFinality,
  reconcileHistoryItem,
  terminalHistoryStatus
} from './codex-history-source-facts'
import { CODEX_RESTORE_MAX_BYTES } from '../../structured/journal/codex-structured-journal-translation-restore'
import { readCodexJournalRecord } from '../../structured/journal/codex-structured-journal-translation-values'

export function createCodexHistoryObservations(input: {
  sessionId: string
  threadId: string
  unfinishedImport?: string
  journal: JournalHistoryItems
  nativePromptKeys: Pick<ReadonlySet<string>, 'has'>
  check: () => void
  retainedHelperBytes: () => number
  /** A helper's thread: its rows take the live translator's keys, so a later live frame and this
   *  import write one row. */
  helper?: CodexHistoryHelper
}) {
  const live = input.helper !== undefined
  let group: CodexHistoryObservedTurn | null = null
  let bytes = 0
  const charge = (delta: number) => {
    bytes += delta
    if (bytes + input.retainedHelperBytes() > CODEX_RESTORE_MAX_BYTES) {
      throw new Error('history-workspace-too-large')
    }
  }
  const row = (key: string) => input.journal.item(input.journal.canonicalItemId(key))
  const { address, savedParent } = codexHistoryAddresses({ ...input, helper: live })
  return {
    get group() {
      return group
    },
    get bytes() {
      return bytes
    },
    release() {
      group = null
      bytes = 0
    },
    async restore(
      turn: Record<string, unknown>,
      shifted?: ReadonlyMap<number, AgentJournalItemIdentity | null>,
      continued = false,
      storageThreadId = input.threadId
    ) {
      input.check()
      const turnId = turn.id
      if (typeof turnId !== 'string' || !turnId) {
        throw new Error('invalid-turn')
      }
      if (turn.threadId !== undefined && turn.threadId !== input.threadId) {
        throw new Error('invalid-thread')
      }
      const turnKey = agentJournalItemKey(
        historyTurnIdentity({ ...input, threadId: storageThreadId }, turnId)
      )
      const imported = input.unfinishedImport === turnId
      if (!group) {
        group = {
          id: turnId,
          source: { id: turnId },
          items: new Map(),
          saved: row(turnKey),
          key: input.journal.canonicalItemId(turnKey),
          hidden: input.journal.presentationRemoved(turnKey)
        }
        charge(retainedSize({ id: turnId, key: group.key }, null))
      }
      const target = group
      if (target.hidden) {
        return
      }
      const next = Object.fromEntries(
        ['id', 'status', 'startedAt', 'completedAt', 'durationMs']
          .filter((key) => turn[key] != null)
          .map((key) => [key, turn[key]])
      )
      // A saved start is Orca's receipt time, which rarely equals Codex's: its status still counts,
      // and a terminal turn may settle a running row, whose content is not final yet.
      target.reported = next.status ?? target.reported
      const constraints = {
        ...target.source,
        ...savedTurnFacts(target.saved, terminalHistoryStatus(next.status))
      }
      const validTurn =
        compatibleHistoryStatus(constraints.status, next.status) &&
        !(constraints.completedAt != null && next.status === 'inProgress') &&
        !(
          constraints.startedAt != null &&
          next.startedAt != null &&
          constraints.startedAt !== next.startedAt
        )
      if (validTurn) {
        const merged = { ...target.source, ...next }
        if (terminalHistoryStatus(target.source.status)) {
          merged.status = target.source.status
        }
        for (const key of ['startedAt', 'completedAt', 'durationMs']) {
          if (target.source[key] != null) {
            merged[key] = target.source[key]
          }
        }
        charge(retainedSize(merged, null) - retainedSize(target.source, null))
        target.source = merged
      }
      // The index belongs to this source only: raw IDs can overlap different slots on resume.
      const source = new Map<string, { key: string; raw: unknown }>()
      const entries: { key: string; raw: unknown; identity: AgentJournalItemIdentity }[] = []
      let ordinal = 0,
        sourceBytes = 0
      for (const raw of Array.isArray(turn.items) ? turn.items : []) {
        input.check()
        const record = readCodexJournalRecord(raw)
        const message = typeof record.type === 'string' && isCodexMessageItemType(record.type)
        const slot = message ? ordinal++ : ordinal
        if (typeof record.id !== 'string' || typeof record.type !== 'string') {
          continue
        }
        if (imported && record.type !== 'agentMessage') {
          continue
        }
        const identity: AgentJournalItemIdentity = imported
          ? importedMessageIdentity(storageThreadId, record.id)
          : message
            ? { provider: 'codex', threadId: storageThreadId, turnId, ordinal: slot }
            : live
              ? codexNonMessageIdentity(storageThreadId, turnId, record.id)
              : codexNonMessageIdentity(storageThreadId, turnId, record.id, true)
        const key = agentJournalItemKey(identity)
        const metadata =
          retainedSize(
            [
              record.id,
              key,
              identity,
              key,
              record.id,
              record.parentCallId,
              record.parentToolCallId
            ],
            null
          ) + 64
        sourceBytes += metadata
        charge(metadata)
        source.set(record.id, { key, raw: actionHint(source.get(record.id)?.raw, record) })
        entries.push({ key, raw, identity })
      }
      const refusedInvocations = new Set<string>()
      const parents = new Map<string, string | null>()
      const prior = new Map<string, CodexHistoryObservation | undefined>()
      for (const { key: sourceKey, raw, identity } of entries) {
        input.check()
        const parsed = readCodexThreadItem(raw)
        if (!parsed) {
          continue
        }
        let observed = historySourceItem(parsed)
        if (!observed) {
          refusedInvocations.add(parsed.id)
          continue
        }
        const at = identity.provider === 'codex' ? shifted?.get(identity.ordinal) : undefined
        const resolved =
          at === null ? null : address(at ?? identity, observed, target, storageThreadId)
        const previous = resolved ? target.items.get(resolved.key) : undefined
        const chosen = previous
          ? {
              identity: previous.identity,
              key: agentJournalItemKey(previous.identity),
              saved: previous.saved,
              aliases: previous.anchors.filter(
                (anchor) => anchor.key !== agentJournalItemKey(previous.identity)
              )
            }
          : resolved
        if (
          !chosen ||
          (observed.threadId !== undefined && observed.threadId !== input.threadId) ||
          (observed.turnId !== undefined && observed.turnId !== turnId)
        ) {
          refusedInvocations.add(parsed.id)
          continue
        }
        const key = chosen.key
        const sourceEntry = source.get(parsed.id)!
        sourceEntry.key = key
        const canonical = input.journal.canonicalItemId(sourceKey)
        const native =
          previous?.native ??
          (input.nativePromptKeys.has(canonical)
            ? canonical
            : observed.type === 'userMessage' &&
                typeof observed.clientId === 'string' &&
                input.nativePromptKeys.has(agentJournalSubmissionKey(observed.clientId))
              ? agentJournalSubmissionKey(observed.clientId)
              : undefined)
        if (native && input.journal.presentationRemoved(native)) {
          target.hidden = true
          target.items.clear()
          break
        }
        if (input.journal.presentationRemoved(chosen.key)) {
          refusedInvocations.add(parsed.id)
          continue
        }
        if (!validTurn && chosen.saved && !previous && !historyItemFinality(observed)) {
          continue
        }
        const constrain = (item: CodexThreadItem) =>
          native ? item : constrainSavedHistoryItem(chosen.saved, item, turnId, input.sessionId)
        const invocation = constrain({
          ...historyInvocationFields(observed),
          type: observed.type,
          id: observed.id
        })
        const invocationValid =
          invocation !== null &&
          (!previous || compatibleHistoryInvocation(previous.item, invocation))
        if (!invocationValid) {
          refusedInvocations.add(parsed.id)
          continue
        }
        refusedInvocations.delete(parsed.id)
        const terminal = validTurn && terminalHistoryStatus(next.status)
        const capped = capHistoryToolOutput(
          observed,
          chosen.saved,
          input.check,
          { turnId, final: terminal || previous?.final || historyItemFinality(observed) },
          previous?.item,
          continued && sourceEntry.raw === undefined ? null : sourceEntry.raw
        )
        if (capped) {
          observed = await capped
        }
        const constrained = constrain(observed)
        const accepted = constrained && reconcileHistoryItem(previous, constrained, terminal)
        if (!accepted) {
          continue
        }
        const parent = accepted.item.parentCallId ?? accepted.item.parentToolCallId
        parents.set(key, typeof parent === 'string' ? parent : null)
        const anchors: HistoryAnchor[] = chosen.saved
          ? [{ key: chosen.key, saved: chosen.saved }, ...chosen.aliases]
          : []
        const observation: CodexHistoryObservation = {
          ...accepted,
          identity: chosen.identity,
          saved: chosen.saved,
          ...(native ? { native } : {}),
          anchors,
          bytes: 0
        }
        observation.bytes = retainedSize(
          {
            item: observation.item,
            identity: observation.identity,
            native,
            parent,
            anchors: anchors.map(({ key, saved }) => [key, saved.itemId, saved.revision])
          },
          chosen.saved
        )
        const rollback = typeof parent === 'string' ? previous : undefined
        charge(observation.bytes - (prior.has(key) || !rollback ? (previous?.bytes ?? 0) : 0))
        if (!prior.has(key) && rollback) {
          prior.set(key, rollback)
        }
        target.items.set(key, observation)
      }
      resolveHistoryDependencies({
        target,
        parents,
        prior,
        source,
        refusedInvocations,
        charge,
        savedParent: (id) => savedParent(id, target, storageThreadId)
      })
      for (const [key, old] of prior) {
        if (old && target.items.get(key) !== old) {
          charge(-old.bytes)
        }
      }
      charge(-sourceBytes)
    }
  }
}
