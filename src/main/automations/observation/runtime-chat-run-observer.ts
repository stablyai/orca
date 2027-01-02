import { structuredAgentSessionTurnFailureEvidence } from '#shared/agent-session/requests/structured-agent-session-turn-failure'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  automationRunResultNotRecorded,
  chatRunSendSignInFailure,
  resolveChatAutomationRun,
  withProviderDetail
} from './automation-chat-run-observation'

import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { automationRunFailure } from '#shared/automations/history/automation-run-failure-copy'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { turnFailureCauseCode } from '../../bots/turns/bot-turn-failure-fields'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  observeStructuredSend,
  structuredSendEvidenceChanged,
  type StructuredSendObservationHost
} from '../../native-chat/agent-session-wire/delivery/structured-agent-session-send-observation'
import { structuredAgentSessionSendTurn } from '#shared/structured-agent-session-send-turn'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import { readAutomationRunReceipt } from '../launch/automation-run-receipt'
import { automationRunOperationId } from '../launch/automation-run-operation'
import type { AutomationRunCompletionObservation } from './run-completion-watcher'
import { tuiAgentDisplayName } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { createAutomationChatRunNoticeWatcher } from './automation-chat-run-notice-watcher'
import { AWAKE_CLOCK_HEARTBEAT_MS, awakeNow } from '../../power/awake-clock'
import { createLimitFollower, reportLimitRun, sendTakenBack } from './limit-continuation'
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

type ConversationStore = Awaited<
  ReturnType<OrcaRuntimeService['parts']['host']['openAgentSessionRecordStore']>
>
type SessionHost = NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>

// Only a failure at or after the latest agent switch belongs to the chat's current agent.
function chatSignInAgent(
  store: ConversationStore,
  sessionId: string,
  fence?: number
): string | null {
  const chat = store.getConversation(sessionId)
  return chat && fence !== undefined && fence >= (chat.providerSwitchedAtFence ?? 1)
    ? (tuiAgentDisplayName(chat.provider) ?? null)
    : null
}

async function readReturnedCard(
  host: SessionHost,
  sessionId: string,
  messageId: string,
  signal: AbortSignal
) {
  try {
    const read = await (
      await host.journalReads(sessionId)
    ).queue({ kind: 'get', messageId, facts: { reopenFloor: null } }, { signal })
    return read.kind === 'get' && read.card?.state === 'returned' ? read.card : undefined
  } catch {
    return undefined
  }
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
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host || !run.chatSessionId) {
    throw new Error('Chat session unavailable')
  }
  const store = await runtime.parts.host.openAgentSessionRecordStore()
  const provider = store.getConversation(run.chatSessionId)?.provider
  const agent = tuiAgentDisplayName(provider ?? 'Agent') ?? 'Agent'
  const originalId = resolveAutomationChatRunMessageId(store, run, sentByRun)
  if (!originalId) {
    return {
      status: 'dispatch_failed',
      ...automationRunFailure('agentCouldNotConfirmPromptOpenChat', { agent })
    }
  }
  const sessionId = run.chatSessionId
  const automation =
    options?.automation ??
    runtime.parts.host
      .requireStore()
      .listAutomations()
      .find((entry) => entry.id === run.automationId)
  await ownerNoticeDatabaseLoading(run, automation, runtime.parts.bots.records.list())
  return new Promise((resolve, reject) => {
    let release: (() => void) | undefined
    let stopTurnEnds: (() => void) | undefined
    const state: ChatRunState = { settled: false, turnItemId: null }
    let epoch = ''
    const limit = createLimitFollower(host, sessionId)
    let stopLimit: (() => void) | undefined
    const noticeWatcher = createAutomationChatRunNoticeWatcher({
      run,
      sessionId,
      automation,
      bots: runtime.parts.bots.records.list(),
      host,
      deps: runtimeNoticeDeps(runtime),
      getTurnItemId: () => state.turnItemId,
      quietMs: options?.quietMs
    })
    const finish = (result?: AutomationRunCompletionObservation, error?: unknown): void => {
      if (state.settled) {
        return
      }
      state.settled = true
      noticeWatcher?.dispose()
      clearTimeout(deadline)
      signal.removeEventListener('abort', abort)
      release?.()
      stopLimit?.()
      if (result && limit.followed) {
        reportLimitRun(
          provider,
          'chat',
          result.status === 'completed'
            ? 'completed'
            : result.errorCode === 'agentNoResultWithin6h'
              ? 'timed_out'
              : 'failed',
          limit.followed
        )
      }
      stopTurnEnds?.()
      if (error) {
        reject(error)
      } else {
        resolve(result!)
      }
    }
    const abort = (): void => finish(undefined, new Error('request_aborted'))
    let deadline: ReturnType<typeof setTimeout> | undefined
    let armedSince: number | null | undefined
    // A usage-limit wait has its own end, and its continue gets the full time again.
    const armDeadline = (since: number | null = run.dispatchedAt ?? run.createdAt): void => {
      if (since === armedSince) {
        return
      }
      armedSince = since
      clearTimeout(deadline)
      if (since === null || state.settled) {
        return
      }
      // An overdue run gets a minute after a restart for its chat's saved result to be read.
      const leftMs = Math.max(60_000, since + 6 * 60 * 60 * 1000 - Date.now())
      const deadlineAt = awakeNow() + leftMs
      const check = (): void => {
        const left = deadlineAt - awakeNow()
        if (left > 0) {
          // A single long timer would come due while the computer sleeps.
          deadline = setTimeout(check, Math.min(left, AWAKE_CLOCK_HEARTBEAT_MS))
          return
        }
        finish({
          status: 'dispatch_failed',
          ...automationRunFailure('agentNoResultWithin6h', { agent })
        })
      }
      check()
    }
    armDeadline()
    const reread = createChatRunReader({
      host,
      store,
      signal,
      sessionId,
      originalId,
      agent,
      sentByRun,
      limit,
      state,
      finish,
      noticeWatcher,
      armDeadline
    })
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) {
      abort()
      return
    }
    stopLimit = host.usageLimitContinue.onDispositionChange((id) => {
      if (!id || id === sessionId) {
        reread()
      }
    })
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
        if (state.settled) {
          return
        }
        if (hint.kind === 'end') {
          finish(undefined, new Error('Chat session host stopped'))
          return
        }
        // Decided as each change arrives, so one that lands during a read always leads to another.
        const changed = structuredSendEvidenceChanged(hint, epoch)
        epoch = hint.cursor?.epoch ?? ''
        if (changed) {
          reread()
        }
        noticeWatcher?.onPublication(hint.kind, hint.commit?.publication)
      },
      error: (error) => finish(undefined, error)
    })
    if (state.settled) {
      release()
    }
  })
}

type ChatRunState = { settled: boolean; turnItemId: string | null }

function chatRunDeadlineSince(
  followed: ReturnType<typeof createLimitFollower>['followed'],
  submission: ReturnType<typeof resolveChatAutomationRun>['submission']
): number | undefined {
  return followed ? (submission?.handedOverAt ?? submission?.submittedAt ?? Date.now()) : undefined
}

/** Another message in the turn shares its usage, which the run's own snapshot can't show. */
async function isSoleInput(
  host: StructuredSendObservationHost,
  sessionId: string,
  submission: AgentJournalSubmission,
  turnItemId: string | undefined
): Promise<boolean> {
  const { clientMessageId, payloadFingerprint: fingerprint } = submission
  const observed = await observeStructuredSend(
    host,
    { sessionId, clientMessageId },
    { caller: 'automation-watch', withoutToolOutput: true }
  ).catch(() => null)
  const placed =
    observed && structuredAgentSessionSendTurn(observed.journal, { clientMessageId, fingerprint })
  return placed?.kind === 'turn' && placed.itemId === turnItemId
}

function createChatRunReader({
  host,
  store,
  signal,
  sessionId,
  originalId,
  agent,
  sentByRun,
  limit,
  state,
  finish,
  noticeWatcher,
  armDeadline
}: {
  host: SessionHost
  store: ConversationStore
  signal: AbortSignal
  sessionId: string
  originalId: string
  agent: string
  sentByRun: boolean
  limit: ReturnType<typeof createLimitFollower>
  state: ChatRunState
  finish: (result?: AutomationRunCompletionObservation, error?: unknown) => void
  noticeWatcher: ReturnType<typeof createAutomationChatRunNoticeWatcher>
  armDeadline: (resumedAt?: number | null) => void
}) {
  let reading = false
  let dirty = false
  let messageId = originalId
  let submissionId = messageId
  const read = async (): Promise<void> => {
    if (state.settled) {
      return
    }
    if (reading) {
      return
    }
    reading = true
    try {
      do {
        dirty = false
        const current = () => !state.settled && !dirty
        const snapshot = await host.reads.automationRun(sessionId, messageId, [submissionId])
        if (!current()) {
          continue
        }
        const queued = await host.reads.queuedSendAnswer(sessionId, messageId)
        if (!current()) {
          continue
        }
        const returnedCard =
          queued && 'queued' in queued && queued.queued.state === 'returned'
            ? await readReturnedCard(host, sessionId, messageId, signal)
            : undefined
        if (!current()) {
          continue
        }
        const { submission, turnItem, observation } = resolveChatAutomationRun(
          snapshot,
          messageId,
          agent,
          queued
        )
        // The snapshot was read without this handed-over message's id, so it may lack its turn.
        if (submission && submission.clientMessageId !== submissionId) {
          submissionId = submission.clientMessageId
          dirty = true
          continue
        }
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
          const prevTurnItemId = state.turnItemId
          state.turnItemId = turnItem?.itemId ?? null
          if (!observation && state.turnItemId && state.turnItemId !== prevTurnItemId) {
            noticeWatcher?.onTurnChanged()
          }
        }
        if (observation?.status === 'dispatch_failed') {
          const next = await limit.after(turnItem?.itemId, submissionId)
          if (!current()) {
            continue
          }
          if (next === 'waiting') {
            armDeadline(null)
            continue
          }
          if (next) {
            messageId = submissionId = next.clientMessageId
            dirty = true
            continue
          }
          if (!turnItem && limit.lastTurn && limit.followed) {
            // A refused Continue says nothing about whether the original prompt ran.
            const { items } = await (
              await host.journalReads(sessionId)
            ).requestFailure('turn', limit.lastTurn)
            if (current()) {
              const fact = agentSessionFailureFact('usageLimitReached', { usageLimit: {} })
              const { error, failureCause } = structuredAgentSessionTurnFailureEvidence(
                items,
                limit.lastTurn
              ) ?? { error: agentSessionFailureSentence(fact, 'row'), failureCause: fact.kind }
              const errorCode = turnFailureCauseCode(failureCause)
              finish({ status: 'dispatch_failed', error, ...(errorCode ? { errorCode } : {}) })
            }
            continue
          }
        }
        if (!observation) {
          if (!turnItem && (await sendTakenBack(host, snapshot, submissionId))) {
            const failure = automationRunFailure('agentDidNotComplete', { agent })
            finish({ status: 'dispatch_failed', ...failure })
            return
          }
          armDeadline(chatRunDeadlineSince(limit.followed, submission))
          continue
        }
        const signIn = chatRunSendSignInFailure(
          { snapshot, messageId, queued, returnedCard, submission, turnItem },
          (fence) => chatSignInAgent(store, sessionId, fence)
        )
        const { claudeChatTurn, ...ended } = signIn
          ? { ...observation, ...signIn }
          : await withProviderDetail(observation, turnItem, host, sessionId, () =>
              chatSignInAgent(store, sessionId, submission?.fence)
            )
        const ownsUsage =
          claudeChatTurn &&
          !limit.followed &&
          submission &&
          (await isSoleInput(host, sessionId, submission, turnItem?.itemId))
        if (!current()) {
          continue
        }
        finish(ownsUsage ? { ...ended, claudeChatTurn } : ended)
        return
      } while (dirty && !state.settled)
    } catch (error) {
      if (!dirty) {
        finish(undefined, error)
      }
    } finally {
      reading = false
      if (dirty && !state.settled) {
        queueMicrotask(() => void read())
      }
    }
  }
  const reread = (): void => {
    dirty = true
    queueMicrotask(() => void read())
  }
  return reread
}
