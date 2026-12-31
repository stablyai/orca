import { journalTurnAnsweredMessages } from '#shared/agent-session/journal/journal-turn-answered-messages'
import { findLinkForSession } from './external-conversation-links'
import { SlackMirror } from './slack-mirror'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentJournalTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { setConnectorClaimSource } from '../native-chat/agent-session-wire/recovery/structured-agent-session-connector-claims'
import type { ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ConversationEvent } from './external-conversation-events'
import type { ExternalConversationHost } from './external-conversation-host'
import { conversationReplyFill } from './external-conversation-reply-fill'
import { usageLimitReplyPause } from './external-conversation-reply-pause'
import { restoreSlackPause } from './external-conversation-restart-cuts'
import { ConnectorReplyRecovery } from './external-conversation-reply-recovery'
import { ExternalConversationSeam } from './external-conversation-seam'
import { quietSeamDeps } from './external-conversation-seam-deps.test-fixture'
import {
  assistantMessageItem,
  openReportContinuationStore,
  PANE_KEY,
  RESETS_AT,
  SESSION_ID,
  turnRecordItem,
  accountFailureStatusItem,
  WORKTREE_ID
} from './external-conversation-report-continuation.test-fixture'

type TurnCompletionEmit = Parameters<ConversationChat['subscribeTurnCompletions']>[0]['emit']

const SCOPE: AgentSessionExecutionLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: WORKTREE_ID,
  workspaceKind: 'folder'
}

const flushMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const statusRow = (state: 'working' | 'done', at: number): AgentStatusIpcPayload => ({
  paneKey: PANE_KEY,
  state,
  prompt: '',
  connectionId: null,
  receivedAt: at,
  stateStartedAt: at,
  structuredHost: 'owned'
})

export function createReportContinuationRig() {
  const backing = openReportContinuationStore()
  let items: AgentJournalRenderItem[] = []
  let submissions: AgentJournalSubmission[] = []
  let sequence = 20
  let currentRow: AgentStatusIpcPayload | null = null
  let activeTurnOpener: AgentJournalRenderItem | null = null
  let nextWorkersReadHook: (() => Promise<void> | void) | null = null
  let root: string | undefined
  let disposition: string | undefined = 'pending'
  const paneListeners = new Set<(change: AgentPaneChange) => void>()
  const completionListeners = new Set<TurnCompletionEmit>()

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat host implements only the methods exercised by ExternalConversationSeam and ConnectorReplyRecovery.
  const chat = {
    deps: {
      store: { getConversation: (id: string) => (id === SESSION_ID ? { currentFence: 1 } : null) }
    },
    conversation: async () => ({ journal: { queuedMessages: { returned: async () => [] } } }),
    publishedWork: (id: string) =>
      id === SESSION_ID
        ? { working: currentRow?.state === 'working', activeTurnOpener, actionablePrompts: [] }
        : undefined,
    subscribeTurnCompletions: (sub: { emit: TurnCompletionEmit }) => {
      completionListeners.add(sub.emit)
      return () => completionListeners.delete(sub.emit)
    },
    observeJournalPublications: () => () => {},
    journalReads: async () => ({
      operationWindow: async () => ({
        snapshot: { sessionId: SESSION_ID, cursor: { epoch: 'e1', sequence }, items, submissions },
        complete: true
      }),
      canonicalItemIds: async (ids: readonly string[]) =>
        ids.map((itemId) => ({ itemId, canonicalItemId: itemId })),
      acceptedSendOfRow: async (id: string) =>
        submissions.find((s) => agentJournalSubmissionKey(s.clientMessageId) === id),
      turnAttribution: async (id: string) => {
        const row = items.find((i) => i.itemId === id)
        const opener = row
          ? items.find((i) => i.itemId === readAgentJournalTurn(row.body)?.userItemId)
          : activeTurnOpener
        return {
          cursor: { epoch: 'e1', sequence },
          turnItemId: items.at(-1)?.itemId ?? 'turn',
          opener,
          stamps: [],
          messages: opener ? journalTurnAnsweredMessages({ items, submissions }, opener, id) : []
        }
      }
    })
  } as unknown as ConversationChat

  const host: ExternalConversationHost = {
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
    bots: {
      refusal: () => null,
      open: async () => ({ worktreeId: WORKTREE_ID, sessionId: SESSION_ID, agent: 'antigravity' }),
      workLinks: async () => []
    },
    workers: {
      read: async () => {
        const hook = nextWorkersReadHook
        nextWorkersReadHook = null
        await hook?.()
        return new Map()
      }
    }
  }
  const usageLimitDisposition = async () => disposition
  const fill = conversationReplyFill(
    () => backing.replyJournal,
    () => {},
    usageLimitReplyPause(
      () => backing.replyJournal,
      async (_, turn) => (disposition === 'pending' ? (root ?? turn) : undefined),
      async () => RESETS_AT
    )
  )

  let recovery: ConnectorReplyRecovery
  let seam: ExternalConversationSeam
  let mirror: SlackMirror
  let events: ConversationEvent[] = []
  let release: () => void

  function bootProcess(): void {
    release?.()
    seam?.dispose('connectors_disabled')
    recovery?.dispose()
    setConnectorClaimSource(null)
    events = []
    recovery = new ConnectorReplyRecovery({
      journal: () => backing.replyJournal,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recovery reads only journalReads, conversation, observeJournalPublications.
      chat: () => chat as never,
      hasSession: () => true,
      isBot: () => true,
      agentOf: () => 'antigravity',
      fillTurn: fill,
      filled: () => {},
      usageLimitDisposition,
      restorePause: restoreSlackPause(backing.store, (end) => seam.tellTurnEnd(end)),
      continuationsSettled: Promise.resolve()
    })
    setConnectorClaimSource((id, cut) => recovery.claimFor(id, cut, backing.store))
    const liveFill = async (turn: Parameters<typeof fill>[0]) => {
      const filledTurn = await fill(turn)
      recovery.turnEnded(turn.sessionId)
      return filledTurn
    }
    mirror = new SlackMirror({
      store: backing.store,
      cloud: () => ({
        cloudFeatures: () => new Set(['slack.mirror']),
        call: async (_path, _sent, schema) => ({ ok: true, value: schema.parse({ ts: '1' }) })
      }),
      orcaName: () => 'Owner',
      botSetting: () => true,
      readMessage: async () => null,
      emitTurnEnd: (event) => seam.tellTurnEnd(event),
      signal: new AbortController().signal
    })
    seam = new ExternalConversationSeam(
      quietSeamDeps({
        store: backing.store,
        receipts: new DeliveryReceipts(() => backing.orchDb),
        readHookRow: (key) => (key === PANE_KEY ? currentRow : null),
        onAgentPaneChange: (listener) => {
          paneListeners.add(listener)
          return () => paneListeners.delete(listener)
        },
        replyFill: () => liveFill,
        slackNotice: recovery.slackNotice,
        flushSlackHolds: recovery.flushSlackHolds,
        slackMirror: () => mirror,
        actsForOf: () => 'owner',
        promptsAudience: () => true
      })
    )
    release = seam.watch(host, (event) => {
      if (event.kind !== 'snapshot') {
        events.push(event)
      }
    })
  }

  bootProcess()

  const pushItem = (entry: Omit<AgentJournalRenderItem, 'revision' | 'sequence'>) => {
    sequence += 1
    items = [...items, { ...entry, revision: 1, sequence }]
  }

  function admitMessage(
    messageId: string,
    body: AgentJournalMessageItem,
    options?: {
      origin?: AgentJournalSubmission['origin']
      continuesTurnItemId?: string
      answeredInTurn?: { turnItemId: string; via: 'start' | 'steer' }
      dispatchState?: AgentJournalSubmission['dispatchState']
      rejection?: AgentJournalSubmission['rejection']
    }
  ): AgentJournalRenderItem {
    const { item, submission } = backing.admitToJournal(messageId, body, options?.answeredInTurn)
    sequence = Math.max(sequence, item.sequence) + 1
    items = [...items, item]
    submissions = [
      ...submissions,
      {
        ...submission,
        origin: options?.origin ?? 'client',
        continuesTurnItemId: options?.continuesTurnItemId,
        ...(options?.rejection
          ? {
              origin: 'host' as const,
              dispatchState: 'rejected' as const,
              handoverRecorded: true,
              rejection: options.rejection
            }
          : {}),
        ...(options?.dispatchState ? { dispatchState: options.dispatchState } : {})
      }
    ]
    return item
  }

  function startTurn(opener: AgentJournalRenderItem, at: number): boolean {
    activeTurnOpener = opener
    currentRow = statusRow('working', at)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ConversationEvents reads only paneKey.
    paneListeners.forEach((listener) => listener({ paneKey: PANE_KEY } as AgentPaneChange))
    return seam.conversationTurn(host.chat, SESSION_ID)
  }

  async function endTurn(input: {
    turnItemId: string
    turnId?: string
    opener: AgentJournalRenderItem
    outcome: AgentJournalTurnOutcome
    at: number
    assistantText?: string
    usageLimit?: boolean
    failure?: AgentSessionFailureFact
  }): Promise<void> {
    const turnId = input.turnId ?? `provider-${input.turnItemId}`
    if (input.assistantText) {
      pushItem(assistantMessageItem(input.turnItemId, input.at, input.assistantText))
    }
    if (input.usageLimit || input.failure) {
      pushItem(accountFailureStatusItem(input.turnItemId, input.at, input.failure))
    }
    pushItem(
      turnRecordItem({
        turnItemId: input.turnItemId,
        turnId,
        openerItemId: input.opener.itemId,
        at: input.at,
        state: 'completed',
        outcome: input.outcome
      })
    )
    currentRow = statusRow('done', input.at)
    completionListeners.forEach((emit) =>
      emit({
        type: 'completion',
        completion: {
          scope: SCOPE,
          sessionId: SESSION_ID,
          turnId,
          outcome: input.outcome,
          completedAt: input.at,
          journalCursor: { epoch: 'e1', sequence }
        }
      })
    )
    await flushMicrotasks()
  }

  function simulateRestartAfterCut(input?: {
    turnItemId: string
    turnId: string
    opener: AgentJournalRenderItem
    at: number
    assistantText?: string
  }): void {
    if (input?.assistantText) {
      pushItem(assistantMessageItem(input.turnItemId, input.at, input.assistantText))
    }
    if (input) {
      pushItem(
        turnRecordItem({
          turnItemId: input.turnItemId,
          turnId: input.turnId,
          openerItemId: input.opener.itemId,
          at: input.at,
          state: 'interrupted'
        })
      )
    }
    activeTurnOpener = null
    currentRow = null
    bootProcess()
  }

  function postedThreadReplies() {
    const turnEndedEvents = events.filter(
      (event): event is Extract<ConversationEvent, { kind: 'turn-ended' }> =>
        event.kind === 'turn-ended'
    )
    const turnEndedMessages = turnEndedEvents
      .filter((event) => typeof event.lastAssistantMessage === 'string')
      .map((event) => event.lastAssistantMessage!)
    return { outboxAnswers: backing.outboxAnswers(), turnEndedMessages, turnEndedEvents }
  }

  return {
    statusChanged: () => recovery.statusChanged(SESSION_ID),
    recover: () => recovery.boot(),
    journalDb: backing.journalDb,
    admitMessage,
    mirror: () => mirror,
    link: () => findLinkForSession(backing.store, SESSION_ID)?.link,
    buildRealWorkerDoneBody: backing.buildRealWorkerDoneBody,
    seam: () => seam,
    chatHost: host.chat,
    startTurn,
    endTurn,
    simulateRestartAfterCut,
    postedThreadReplies,
    setLinks: backing.setLinks,
    store: backing.store,
    setDisposition: (next: string | undefined, turn?: string) => {
      root = turn
      disposition = next
    },
    onNextWorkersRead: (hook: () => Promise<void> | void) => {
      nextWorkersReadHook = hook
    },
    cleanup: () => {
      release()
      seam.dispose('connectors_disabled')
      recovery.dispose()
      setConnectorClaimSource(null)
      backing.close()
    }
  }
}
