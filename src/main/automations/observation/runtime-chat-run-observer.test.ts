import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { AgentJournalSnapshot } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { isAutomationRunDailyFailureCode } from '#shared/automations/history/automation-run-failure-copy'
import { createOrcaI18n, type OrcaI18n } from '#shared/i18n/orca-i18n-instance'
import desktopSpanish from '../../../renderer/src/i18n/locales/es.json'
import mobileSpanish from '../../../../mobile/src/i18n/locales/es.json'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { automationRunOperationId } from '../launch/automation-run-operation'
import { observeAutomationChatRun } from './runtime-chat-run-observer'

type RunErrorFields = Pick<AutomationRun, 'error' | 'errorCode' | 'errorParams'>
const { i18n: desktopI18n } = await vi.importActual<{
  i18n: {
    addResourceBundle: (lng: string, ns: string, res: unknown, deep: boolean, over: boolean) => void
    changeLanguage: (lng: string) => Promise<unknown>
  }
}>('../../../renderer/src/i18n/i18n')
const { automationRunErrorText: desktopRunErrorText } = await vi.importActual<{
  automationRunErrorText: (run: RunErrorFields) => string | null
}>('../../../renderer/src/components/automations/runs/automation-run-error-copy')
const { automationRunErrorText: mobileRunErrorText } = await vi.importActual<{
  automationRunErrorText: (run: RunErrorFields, t: OrcaI18n['translate']) => string | null
}>('../../../../mobile/src/automations/automation-run-presentation')

// After a restart: a run that sends its own prompt is found by its run-derived message id, in a chat
// or a room; one sent before those ids existed settles failed once its chat is idle; a launched Chat
// run still needs its launch receipt.
const NOW = Date.parse('2026-11-25T09:00:00Z')
const run: AutomationRun = {
  id: 'run-7',
  automationId: 'auto-1',
  title: 'Daily report',
  scheduledFor: NOW,
  status: 'dispatched',
  trigger: 'manual',
  workspaceId: 'ws-1',
  sessionKind: 'chat',
  chatSessionId: 'chat-1',
  terminalSessionId: null,
  terminalPaneKey: null,
  terminalPtyId: null,
  outputSnapshot: null,
  precheckResult: null,
  usage: null,
  error: null,
  startedAt: NOW,
  dispatchedAt: NOW,
  createdAt: NOW
}

function chatWith(messageId: string, outcome: 'success' | 'failure'): AgentJournalSnapshot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the run read uses
  return {
    sessionId: 'chat-1',
    cursor: { epoch: 'e', sequence: 1 },
    submissions: [
      {
        clientMessageId: messageId,
        fence: 1,
        payloadFingerprint: '',
        dispatchState: 'accepted',
        providerItemId: null,
        reason: null
      }
    ],
    items: [
      {
        itemId: 'turn-1',
        body: {
          kind: 'turn',
          turnId: 'turn-1',
          state: 'completed',
          outcome,
          userItemId: agentJournalSubmissionKey(messageId)
        }
      },
      {
        itemId: 'reply-1',
        turnScope: { kind: 'turn', turnItemId: 'turn-1' },
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Report sent.' }]
        }
      }
    ]
  } as unknown as AgentJournalSnapshot
}

type Chat = {
  snapshot: AgentJournalSnapshot
  working: boolean
  provider?: string
  workReads?: number
  operationRow?: unknown
  turnEnded?: () => void
  cancel?: () => void
  reads?: number
  queueReads?: number
  journal?: unknown
  queued?: unknown
  queueCard?: unknown | ((signal?: AbortSignal) => Promise<unknown>)
  publish?: (hint: unknown) => void
  afterSnapshot?: () => void
  afterQueued?: () => void
  failureDetail?: string | Error
  failureItems?: unknown[]
}

function observeAfterRestart(chat: Chat, sentByRun: boolean) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host reads the observer calls
  setStructuredAgentSessionHost({
    reads: {
      automationRun: async (_sessionId: string, messageId: string, inputIds: readonly string[]) => {
        chat.reads = (chat.reads ?? 0) + 1
        const { snapshot } = chat
        chat.afterSnapshot?.()
        const asked = snapshot.submissions.some(({ clientMessageId: id }) =>
          [messageId, ...inputIds].includes(id)
        )
        return asked ? snapshot : { ...snapshot, submissions: [], items: [] }
      },
      queuedSendAnswer: async () => {
        const { queued } = chat
        chat.afterQueued?.()
        return queued ?? null
      }
    },

    journalReads: async () => ({
      queue: async (_query: unknown, options?: { signal?: AbortSignal }) => {
        chat.queueReads = (chat.queueReads ?? 0) + 1
        const card =
          typeof chat.queueCard === 'function'
            ? await chat.queueCard(options?.signal)
            : chat.queueCard
        if (card instanceof Error) {
          throw card
        }
        return { kind: 'get', card: card ?? null }
      },
      requestFailure: async () => {
        if (chat.failureDetail instanceof Error) {
          throw chat.failureDetail
        }
        return {
          submissions: [],
          items: chat.failureItems ?? [
            {
              itemId: 'err-1',
              turnScope: { kind: 'turn', turnItemId: 'turn-1' },
              body: {
                kind: 'status',
                tone: 'error',
                text: "Claude couldn't respond.",
                failure: agentSessionFailureFact('providerUnavailable', {
                  detail: { text: chat.failureDetail ?? '', audience: 'log' }
                })
              }
            }
          ]
        }
      }
    }),
    currentWork: async () => {
      chat.workReads = (chat.workReads ?? 0) + 1
      return { working: () => chat.working, hasActionablePrompt: () => false }
    },
    subscribeTurnCompletions: (listener: { emit: (event: unknown) => void }) => {
      chat.turnEnded = () =>
        listener.emit({ type: 'completion', completion: { sessionId: 'chat-1' } })
      return () => {}
    },
    observeConversationPublications: (
      _sessionId: string,
      observer: { next: (hint: unknown) => void }
    ) => {
      chat.publish = (hint) =>
        observer.next({ journal: chat.journal ?? null, source: 'local', ...Object(hint) })
      queueMicrotask(() => chat.publish?.({ kind: 'snapshot' }))
      return () => {}
    }
  } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the runtime calls the observer makes
  const runtime = {
    parts: {
      bots: { records: { list: () => [] } },
      host: {
        openAgentSessionRecordStore: async () => ({
          getOperationRow: () => chat.operationRow,
          getConversation: () => ({
            provider: chat.provider ?? 'claude',
            location: { workspaceId: 'ws-1' }
          })
        }),
        requireStore: () => ({ listAutomations: () => [] })
      },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} }
    }
  } as unknown as OrcaRuntimeService
  const controller = new AbortController()
  chat.cancel = () => controller.abort()
  return observeAutomationChatRun(runtime, run, controller.signal, sentByRun)
}

const derivedId = automationRunOperationId(run, 'run-message')

beforeEach(() => {
  // Only the clock: the run's 6-hour deadline counts from NOW.
  vi.useFakeTimers({ now: NOW + 60_000, toFake: ['Date'] })
})
afterEach(() => {
  vi.useRealTimers()
  setStructuredAgentSessionHost(null)
})

it('settles a run from its own turn after a restart, by how that turn ended', async () => {
  const finished = await observeAfterRestart(
    { snapshot: chatWith(derivedId, 'success'), working: false },
    true
  )
  expect(finished.status).toBe('completed')
  expect(finished.error).toBeNull()
  expect(finished.outputSnapshot?.content.trim()).toBe('Report sent.')

  const failed = await observeAfterRestart(
    { snapshot: chatWith(derivedId, 'failure'), working: false },
    true
  )
  expect(failed.status).toBe('dispatch_failed')
})

// Every fake read is a microtask, so one macrotask lets the observer finish all it can do.
const observerIdle = () => new Promise((resolve) => setImmediate(resolve))
const RESET = { kind: 'reset', cursor: { epoch: 'e', sequence: 1 } }

function commitOf(items: unknown[], inputChanged = false) {
  return {
    kind: 'commit',
    cursor: { epoch: 'e', sequence: 2 },
    commit: { inputChanged, publication: { items, cards: [] } }
  }
}

function stillRunning(ended: AgentJournalSnapshot): AgentJournalSnapshot {
  const [turn] = ended.items
  const body = { ...turn.body, state: 'running', outcome: undefined }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the same turn row before its end
  return { ...ended, items: [{ ...turn, body }] } as unknown as AgentJournalSnapshot
}

function watch(chat: Chat) {
  const seen: { settled?: Awaited<ReturnType<typeof observeAfterRestart>> } = {}
  void observeAfterRestart(chat, true).then(
    (value) => (seen.settled = value),
    () => {}
  )
  return seen
}

it('settles a run whose turn ends right after the run was read as still going', async () => {
  const ended = chatWith(derivedId, 'success')
  const chat: Chat = { snapshot: stillRunning(ended), working: true }
  const seen = watch(chat)
  await observerIdle()

  // The end is saved once this read has its answer, and announced only after the read is over.
  chat.afterSnapshot = () => {
    chat.snapshot = ended
  }
  chat.publish?.(RESET)
  await observerIdle()
  expect(chat.snapshot).toBe(ended)
  expect(seen.settled).toBeUndefined()

  chat.publish?.(commitOf([ended.items[0]]))
  await observerIdle()
  expect(seen.settled?.status).toBe('completed')
  expect(seen.settled?.outputSnapshot?.content.trim()).toBe('Report sent.')
})

const fact = agentSessionFailureFact
const emptyChat = (): AgentJournalSnapshot =>
  ({
    sessionId: 'chat-1',
    cursor: { epoch: 'e', sequence: 1 },
    submissions: [],
    items: []
  }) as never
const runWith = (patch: Partial<Chat>) =>
  observeAfterRestart({ snapshot: emptyChat(), working: false, ...patch }, true)
const queued = (state: 'returned' | 'withdrawn') => ({
  clientMessageId: derivedId,
  queued: { messageId: derivedId, position: 0, state }
})
const card = (state: string, rejection: unknown, messageId = derivedId) => ({
  messageId,
  state,
  returnedRejection: rejection
})
const rejected = (dispatchState: 'rejected' | 'unknown', rejection: unknown) =>
  ({
    ...emptyChat(),
    submissions: [
      {
        clientMessageId: derivedId,
        fence: 1,
        payloadFingerprint: '',
        dispatchState,
        providerItemId: null,
        reason: null,
        rejection
      }
    ]
  }) as never
const row = (body: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  itemId: 'err-1',
  turnScope: { kind: 'turn', turnItemId: 'turn-1' },
  ...extra,
  body: { kind: 'status', tone: 'error', text: '', ...body }
})

it('codes typed sign-in failures on returned cards, rejected sends and failed turns, and localizes them with fallbacks', async () => {
  const fromCard = await runWith({
    queued: queued('returned'),
    queueCard: card(
      'returned',
      fact('notSignedIn', {
        account: 'managed',
        detail: { text: 'secret-token', audience: 'person' }
      })
    )
  })
  expect(fromCard).toMatchObject({
    status: 'dispatch_failed',
    errorCode: 'agentAuthFailed',
    errorParams: { agent: 'Claude', account: 'managed' }
  })
  expect(fromCard.error).not.toContain('secret-token')
  expect(fromCard.providerDetail).toBeUndefined()
  expect(isAutomationRunDailyFailureCode(fromCard.errorCode)).toBe(true)

  const fromRejected = await runWith({
    provider: 'codex',
    snapshot: rejected('rejected', fact('notSignedIn'))
  })
  expect(fromRejected).toMatchObject({
    status: 'dispatch_failed',
    errorCode: 'agentAuthFailed',
    errorParams: { agent: 'Codex' }
  })
  expect(fromRejected.providerDetail).toBeUndefined()

  const fromTurn = await runWith({
    snapshot: chatWith(derivedId, 'failure'),
    failureItems: [
      row({
        failure: fact('notSignedIn', {
          account: 'system',
          detail: { text: 'oauth-secret', audience: 'log' }
        })
      })
    ]
  })
  expect(fromTurn).toMatchObject({
    status: 'dispatch_failed',
    errorCode: 'agentAuthFailed',
    errorParams: { agent: 'Claude', account: 'system' }
  })
  expect(fromTurn.outputSnapshot?.content.trim()).toBe('Report sent.')
  expect(fromTurn.error).not.toContain('oauth-secret')
  expect(fromTurn.providerDetail).toBeUndefined()

  desktopI18n.addResourceBundle('es', 'translation', desktopSpanish, true, true)
  const { i18n: mobileI18n, translate: mobileT } = createOrcaI18n({
    englishResources: {},
    loadCatalog: async () => mobileSpanish
  })
  try {
    await desktopI18n.changeLanguage('es')
    await mobileI18n.changeLanguage('es')
    const asRun = {
      error: fromTurn.error ?? null,
      errorCode: fromTurn.errorCode,
      errorParams: fromTurn.errorParams
    }
    expect(desktopRunErrorText(asRun)).not.toBe(fromTurn.error)
    expect(mobileRunErrorText(asRun, mobileT)).not.toBe(fromTurn.error)
    for (const fallback of [
      { error: 'Stored fallback', errorCode: 'agentAuthFailed' },
      {
        error: 'Future host',
        errorCode: 'agentAuthFailed',
        errorParams: { agent: 'Claude', account: 'future' }
      },
      { error: 'Old row' }
    ]) {
      expect(desktopRunErrorText(fallback)).toBe(fallback.error)
      expect(mobileRunErrorText(fallback, mobileT)).toBe(fallback.error)
    }
  } finally {
    await desktopI18n.changeLanguage('en')
  }
})

it('never reports sign-in on non-auth failures, withdrawn or replaced cards, stale turns, child items or aborts', async () => {
  const withdrawn: Chat = {
    snapshot: emptyChat(),
    working: false,
    queued: queued('withdrawn'),
    queueCard: card('returned', fact('notSignedIn'))
  }
  expect((await observeAfterRestart(withdrawn, true)).errorCode).toBe(
    'agentDidNotReceiveQueuedPrompt'
  )
  expect(withdrawn.queueReads ?? 0).toBe(0)

  for (const queueCard of [
    card('returned', fact('cliMissing')),
    card('returned', fact('providerRejected')),
    card('waiting', fact('notSignedIn')),
    card('returned', fact('notSignedIn'), 'other'),
    null,
    new Error('unreadable')
  ]) {
    expect((await runWith({ queued: queued('returned'), queueCard })).errorCode).toBe(
      'agentDidNotReceiveQueuedPrompt'
    )
  }

  for (const [state, kind] of [
    ['rejected', 'cliMissing'],
    ['rejected', 'providerRejected'],
    ['unknown', 'notSignedIn']
  ] as const) {
    expect((await runWith({ snapshot: rejected(state, fact(kind)) })).errorCode).toBe(
      'agentCouldNotConfirmPromptOpenChatRunningItAgain'
    )
  }

  const rawFrame = {
    provider: 'claude',
    kind: 'error',
    payload: { head: '', byteLength: 0, digest: '', truncated: false }
  }
  const authRow = row({ failure: fact('notSignedIn') })
  for (const failureItems of [
    [row({ text: 'Claude is not signed in', providerFrame: rawFrame })],
    [authRow, row({ failure: fact('providerRejected') })],
    [authRow, row({ text: 'Forbidden', providerFrame: rawFrame })],
    [row({ failure: fact('notSignedIn') }, { agentId: 'child-1' })],
    [
      row(
        { failure: fact('notSignedIn') },
        { turnScope: { kind: 'turn', turnItemId: 'other-turn' } }
      )
    ],
    [row({ failure: fact('providerRetrying') })]
  ]) {
    expect(
      (await runWith({ snapshot: chatWith(derivedId, 'failure'), failureItems })).errorCode
    ).toBe('agentDidNotComplete')
  }
  expect(
    (
      await runWith({
        snapshot: chatWith(derivedId, 'failure'),
        failureDetail: new Error('unreadable')
      })
    ).errorCode
  ).toBe('agentDidNotComplete')

  for (const patch of [
    { state: 'interrupted', outcome: 'failure' },
    { outcome: 'cancellation' },
    { outcome: 'superseded' }
  ] as const) {
    const snap = chatWith(derivedId, 'failure')
    const [turn, ...rest] = snap.items
    expect(
      (
        await runWith({
          snapshot: {
            ...snap,
            items: [{ ...turn, body: { ...turn.body, ...patch } }, ...rest]
          } as never,
          failureItems: [authRow]
        })
      ).errorCode
    ).not.toBe('agentAuthFailed')
  }

  let releaseCard: (() => void) | undefined
  const dirtyChat: Chat = {
    snapshot: emptyChat(),
    working: true,
    queued: queued('returned'),
    queueCard: () =>
      new Promise((resolve) => (releaseCard = () => resolve(card('returned', fact('notSignedIn')))))
  }
  const dirtyPending = observeAfterRestart(dirtyChat, true)
  await observerIdle()
  dirtyChat.queued = null
  dirtyChat.snapshot = chatWith(derivedId, 'success')
  dirtyChat.publish?.(RESET)
  releaseCard?.()
  expect(await dirtyPending).toMatchObject({ status: 'completed', error: null })

  const abortChat: Chat = {
    snapshot: emptyChat(),
    working: true,
    queued: queued('returned'),
    queueCard: () => new Promise(() => {})
  }
  const abortPending = observeAfterRestart(abortChat, true)
  await observerIdle()
  abortChat.cancel?.()
  await expect(abortPending).rejects.toThrow('request_aborted')
})
