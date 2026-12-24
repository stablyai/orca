import {
  automationRunResultNotRecorded,
  resolveChatAutomationRun,
  withProviderDetail
} from './automation-chat-run-observation'

import type { JournalPublication } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversations'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { automationRunFailure } from '../../../shared/automations/history/automation-run-failure-copy'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readAutomationRunReceipt } from '../launch/automation-run-receipt'
import { automationRunOperationId } from '../launch/automation-run-operation'
import type { AutomationRunCompletionObservation } from './run-completion-watcher'
import { tuiAgentDisplayName } from '../../../shared/agent-launch/catalog/tui-agent-display-names'
import { createAutomationChatRunNoticeWatcher } from './automation-chat-run-notice-watcher'
import { ownerNoticeDatabaseLoading, runtimeNoticeDeps } from './automation-run-owner-notice'

export type ObserveAutomationChatRunOptions = {
  automation?: Automation
  quietMs?: number
}

/** The run's prompt message id: run-derived for self-sent runs, or from its accepted chat receipt. */
export function resolveAutomationChatRunMessageId(
  store: Parameters<typeof readAutomationRunReceipt>[0] | undefined,
  run: Pick<AutomationRun, 'id' | 'createdAt' | 'chatSessionId'>,
  sentByRun: boolean
): string | null {
  if (sentByRun) {
    return automationRunOperationId(run, 'run-message')
  }
  const receipt = store ? readAutomationRunReceipt(store, run) : null
  return receipt?.kind === 'chat' && receipt.sessionId === run.chatSessionId && receipt.accepted
    ? receipt.messageId
    : null
}

/** `sentByRun`: the run sent its prompt into an existing or new chat itself, under its run-derived
 *  message id, rather than through a launch that leaves a receipt. */
export async function observeAutomationChatRun(
  runtime: OrcaRuntimeService,
  run: AutomationRun,
  signal: AbortSignal,
  sentByRun = false,
  options?: ObserveAutomationChatRunOptions
): Promise<AutomationRunCompletionObservation> {
  await runtime.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host || !run.chatSessionId) {
    throw new Error('Chat session unavailable')
  }
  const store = await runtime.openAgentSessionRecordStore()
  const agent =
    tuiAgentDisplayName(store.getConversation(run.chatSessionId)?.provider ?? 'Agent') ?? 'Agent'
  const messageId = resolveAutomationChatRunMessageId(store, run, sentByRun)
  if (!messageId) {
    return {
      status: 'dispatch_failed',
      ...automationRunFailure('agentCouldNotConfirmPromptOpenChat', { agent })
    }
  }
  const sessionId = run.chatSessionId
  const automation =
    options?.automation ??
    runtime
      .requireStore?.()
      .listAutomations?.()
      .find((entry) => entry.id === run.automationId)
  await ownerNoticeDatabaseLoading(run, automation, runtime.bots?.list() ?? [])
  return new Promise((resolve, reject) => {
    let release: (() => void) | undefined
    let stopTurnEnds: (() => void) | undefined
    let settled = false
    let reading = false
    let dirty = false
    let fingerprint = ''
    let observed = Promise.resolve()
    let source: JournalPublication['source'] = null
    let currentJournal: JournalPublication['journal'] = null
    let cursor: JournalPublication['cursor']
    let revision = 0
    let submissionId = messageId
    let providerItemId: string | null = null
    let turnItemId: string | null = null
    const noticeWatcher = createAutomationChatRunNoticeWatcher({
      run,
      sessionId,
      automation,
      bots: runtime.bots?.list() ?? [],
      host,
      deps: runtimeNoticeDeps(runtime),
      getTurnItemId: () => turnItemId,
      quietMs: options?.quietMs
    })
    const finish = (result?: AutomationRunCompletionObservation, error?: unknown): void => {
      if (settled) {
        return
      }
      settled = true
      source = null
      currentJournal = null
      cursor = undefined
      noticeWatcher?.dispose()
      clearTimeout(deadline)
      signal.removeEventListener('abort', abort)
      release?.()
      stopTurnEnds?.()
      if (error) {
        reject(error)
      } else {
        resolve(result!)
      }
    }
    const abort = (): void => finish(undefined, new Error('request_aborted'))
    const deadline = setTimeout(
      () =>
        finish({
          status: 'dispatch_failed',
          ...automationRunFailure('agentNoResultWithin6h', { agent })
        }),
      Math.max(1, (run.dispatchedAt ?? run.createdAt) + 6 * 60 * 60 * 1000 - Date.now())
    )
    // Keys and reads start when called, so a later turn id cannot change an earlier hint's answer.
    const interest = async (): Promise<string> => {
      const journal = currentJournal
      const card = await journal?.queuedMessages.get(messageId)
      const turnId = turnItemId
      const [entry, root] = await Promise.all([
        journal?.reads.submission(card?.consumedAs ?? submissionId),
        journal && turnId
          ? journal.reads.canonicalItemId(turnId).then((id) => journal.reads.item(id))
          : null
      ])
      const turn = root ? readAgentJournalTurn(root.body) : null
      return JSON.stringify([
        card?.state,
        card?.consumedAs,
        entry?.clientMessageId,
        entry?.dispatchState,
        entry?.providerItemId,
        entry?.answeredInTurn,
        root && turn
          ? [root.itemId, turn.userItemId, turn.state, readAgentJournalTurnOutcome(turn)]
          : null
      ])
    }
    const read = async (): Promise<void> => {
      if (settled) {
        return
      }
      if (reading) {
        return
      }
      reading = true
      try {
        do {
          dirty = false
          const version = revision
          const readingSource = source
          const current = () => !settled && version === revision && readingSource === source
          // Noted before the read, so a turn that ends during it still differs from the note.
          const semantic = interest()
          const recorded = observed
            .then(() => semantic)
            .then((value) => {
              fingerprint = value
            })
          observed = recorded.catch(() => {})
          await recorded
          const snapshot = await host.automationRun(sessionId, messageId, [submissionId])
          if (!current()) {
            continue
          }
          const queued = await host.queuedSendAnswer(sessionId, messageId)
          if (!current()) {
            continue
          }
          const { submission, turnItem, observation } = resolveChatAutomationRun(
            snapshot,
            messageId,
            agent,
            queued
          )
          // A dispatched run's prompt was already taken, so a chat without it holds a run sent before
          // prompts had derived ids. Decide only once the chat is idle, so a running turn can finish.
          if (sentByRun && !submission && !queued) {
            const work = await host.currentWork(sessionId)
            if (!current()) {
              continue
            }
            if (!work || (!work.working() && !work.hasActionablePrompt())) {
              finish({ status: 'dispatch_failed', ...automationRunResultNotRecorded(agent) })
              return
            }
            continue
          }
          if (submission) {
            const prevTurnItemId = turnItemId
            submissionId = submission.clientMessageId
            providerItemId = submission.providerItemId
            turnItemId = turnItem?.itemId ?? null
            if (!observation && turnItemId && turnItemId !== prevTurnItemId) {
              noticeWatcher?.onTurnChanged()
            }
          }
          if (observation) {
            finish(await withProviderDetail(observation, turnItem, host, sessionId))
            return
          }
        } while (dirty && !settled)
      } catch (error) {
        if (!dirty) {
          finish(undefined, error)
        }
      } finally {
        reading = false
        if (dirty && !settled) {
          queueMicrotask(() => void read())
        }
      }
    }
    const reread = (): void => {
      revision++
      dirty = true
      queueMicrotask(() => void read())
    }
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) {
      abort()
      return
    }
    // A chat's turn end is when an unmatched run's chat goes idle.
    stopTurnEnds = sentByRun
      ? host.subscribeTurnCompletions({
          id: `automation-run:${run.id}`,
          emit: (event) => {
            if (event.type === 'completion' && event.completion.sessionId === sessionId) {
              reread()
            }
          }
        })
      : undefined
    release = host.observeConversationPublications(sessionId, {
      next: (hint) => {
        if (settled) {
          return
        }
        if (hint.kind === 'end') {
          finish(undefined, new Error('Chat session host stopped'))
          return
        }
        currentJournal = hint.journal
        const commit = hint.commit
        const publication = commit?.publication
        const currentCursor = cursor
        const contiguous =
          currentCursor &&
          commit &&
          hint.cursor?.epoch === currentCursor.epoch &&
          hint.cursor.sequence >= currentCursor.sequence
        const linked =
          publication?.cards.some(
            (card) =>
              card.messageId === messageId &&
              card.consumedAs !== undefined &&
              card.consumedAs !== submissionId
          ) ||
          publication?.items.some((item) => {
            const turn = readAgentJournalTurn(item.body)
            return (
              (item.body.kind === 'message' && item.body.role === 'user') ||
              (turn &&
                !turnItemId &&
                !item.agentId &&
                (providerItemId === null ||
                  turn.userItemId === providerItemId ||
                  turn.userItemId === agentJournalSubmissionKey(submissionId)))
            )
          })
        const structural = source !== hint.source || hint.kind !== 'commit' || !contiguous || linked
        source = hint.source
        cursor = hint.cursor
        if (structural) {
          reread()
        }
        noticeWatcher?.onPublication(hint.kind, publication)
        // Chained so each hint compares against the fingerprint recorded before it.
        const semantic = interest()
        observed = observed
          .then(() => semantic)
          .then((value) => {
            const changed = value !== fingerprint
            fingerprint = value
            if (changed && !structural && !settled) {
              reread()
            }
          })
          .catch((error: unknown) => finish(undefined, error))
      },
      error: (error) => finish(undefined, error)
    })
    if (settled) {
      release()
    }
  })
}
