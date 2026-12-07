import { afterEach, describe, expect, it } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_MESSAGE_SOURCE,
  USER_MESSAGE_SOURCE
} from '../../shared/agent-session/journal/agent-session-message-source'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import type { JournalSendAdmissionResult } from '../native-chat/agent-session-journal/journal-send-admission'
import { copyJournalCurrentWorkAuthority } from '../native-chat/agent-session-journal/journal-observer-read'
import { wireStructuredAgentSessionQueuedMessages } from '../native-chat/agent-session-wire/delivery/structured-agent-session-queued-wiring'
import { captureHostStructuredAgentSessionWork } from '../native-chat/agent-session-wire/observations/structured-agent-session-read-work'
import type {
  AdmittedMessage,
  StructuredAgentSessionHostSession
} from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { StructuredAgentSessionMutationContext } from '../native-chat/agent-session-wire/operations/structured-agent-session-mutation-context'
import { externalConversationMailBinding } from '../runtime/orca-runtime-bot-session-host'
import type { ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ConversationEvent } from './external-conversation-events'
import type { ExternalConversationHost } from './external-conversation-host'
import {
  conversationReplyFill,
  type ConversationReplyFill
} from './external-conversation-reply-fill'
import { ExternalConversationSeam } from './external-conversation-seam'
import { isConversationReport } from './external-conversation-turn-opener'
import type { SlackMirror } from './slack-mirror'
import {
  STEERING_PANE_KEY,
  STEERING_SCOPE,
  STEERING_SESSION_ID,
  STEERING_THREAD,
  STEERING_WORKTREE_ID,
  cleanupMailSteeringRigs,
  createSteeringStoreEnv,
  flushMicrotasks,
  registerRigCleanup,
  statusRow
} from './external-conversation-mail-steering-audience.test-fixture'

type TurnCompletionEmit = Parameters<ConversationChat['subscribeTurnCompletions']>[0]['emit']

afterEach(cleanupMailSteeringRigs)

async function createMailSteeringRig(options: {
  mailJoinsTurn: boolean
  linkKind?: 'bot' | 'bot-chat' | 'plain'
  mirror?: boolean
}) {
  const env = await createSteeringStoreEnv({
    linkKind: options.linkKind ?? 'bot',
    mirror: options.mirror
  })
  let { fence, record } = await env.reserveAndProve(null, '1')
  let journal = await env.openJournal()

  const sessionsMap = new Map<string, StructuredAgentSessionHostSession>()
  const sessions = Object.assign(sessionsMap, { touch: () => {} })
  const installSession = (gen: string) => {
    sessions.set(STEERING_SESSION_ID, {
      journal,
      params: {
        envelope: {
          sessionId: STEERING_SESSION_ID,
          clientOperationId: `${env.tick()}-${gen.padEnd(32, '2')}`,
          expectedRuntimeFence: fence,
          payloadFingerprint: `fp-${gen}`
        },
        location: record.location,
        provider: record.provider,
        agent: record.provider,
        accountHome: record.accountHome,
        runtimeKind: 'native'
      },
      child: { phase: 'ready', generation: gen, fence, heldSends: () => new Set<string>() }
    })
  }
  installSession('gen-1')

  let currentRow: AgentStatusIpcPayload | null = null
  let activeTurnOpener: AgentJournalRenderItem | null = null
  let activeTurn: {
    turnId: string
    turnItemId: string
    turnIdentity: { provider: 'claude'; sessionId: string; uuid: string }
    openerClientMessageId: string
  } | null = null
  let turnCounter = 0
  let msgCounter = 0
  const paneListeners = new Set<(change: AgentPaneChange) => void>()
  const completionListeners = new Set<TurnCompletionEmit>()
  const events: ConversationEvent[] = []
  const claimedInDrain: {
    clientMessageId: string
    steer: boolean
    body: AgentJournalMessageItem
  }[] = []

  const readItemByClientMessageId = async (clientMessageId: string) => {
    const itemId = agentJournalSubmissionKey(clientMessageId)
    const { snapshot } = await journal.reads.operationWindow({
      itemIds: [itemId],
      anchorsOnly: false,
      withoutToolOutput: true
    })
    return snapshot.items.find((item) => item.itemId === itemId) ?? null
  }

  const startTurnForSubmission = async (clientMessageId: string) => {
    turnCounter += 1
    const turnId = `turn-${turnCounter}`
    const turnIdentity = {
      provider: 'claude' as const,
      sessionId: STEERING_SESSION_ID,
      uuid: turnId
    }
    const at = env.tick()
    await journal.resolveDispatch({
      clientMessageId,
      fence,
      state: 'accepted',
      providerIdentity: {
        provider: 'claude',
        sessionId: STEERING_SESSION_ID,
        uuid: `prov-${clientMessageId}`
      },
      answeredInTurn: { turn: turnIdentity, via: 'start' }
    })
    const turnRow = await journal.appendItem(
      turnIdentity,
      {
        kind: 'turn',
        turnId,
        state: 'running',
        startedAt: at,
        userItemId: agentJournalSubmissionKey(clientMessageId)
      },
      { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    activeTurnOpener = await readItemByClientMessageId(clientMessageId)
    activeTurn = {
      turnId,
      turnItemId: turnRow.itemId,
      turnIdentity,
      openerClientMessageId: clientMessageId
    }
    currentRow = statusRow('working', at)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ConversationEvents reads only paneKey.
    paneListeners.forEach((listener) => listener({ paneKey: STEERING_PANE_KEY } as AgentPaneChange))
  }

  const acceptSteeredSubmission = async (clientMessageId: string) => {
    if (!activeTurn) {
      throw new Error('expected activeTurn when accepting a steered submission')
    }
    env.tick(100)
    await journal.resolveDispatch({
      clientMessageId,
      fence,
      state: 'accepted',
      providerIdentity: {
        provider: 'claude',
        sessionId: STEERING_SESSION_ID,
        uuid: `prov-${clientMessageId}`
      },
      answeredInTurn: { turn: activeTurn.turnIdentity, via: 'steer' }
    })
  }

  const notifyMessageAdmitted = (message: AdmittedMessage) => {
    seam.messageAdmitted(message)
    slackMirror.admitted(message)
  }

  const submitViaSendAdmission = async (params: {
    clientMessageId?: string
    body: AgentJournalMessageItem
    deliveryMode: 'queue' | 'steer'
    fromPerson: boolean
    fromAgent: boolean
  }): Promise<{ kind: 'sent' | 'queued'; clientMessageId: string }> => {
    msgCounter += 1
    const clientMessageId =
      params.clientMessageId ?? `${env.tick()}-${String(msgCounter).padStart(32, '0')}`
    const source = params.fromPerson
      ? USER_MESSAGE_SOURCE
      : params.fromAgent
        ? AGENT_MESSAGE_SOURCE
        : undefined
    const commit = await journal.write(
      {
        kind: 'send-admission',
        input: {
          clientMessageId,
          body: params.body,
          payloadFingerprint: agentSessionSendBodyFingerprint(STEERING_SESSION_ID, params.body),
          fence,
          handoverRecorded: true,
          origin: params.fromPerson ? 'client' : 'host',
          ...(source ? { source } : {})
        },
        fromPerson: params.fromPerson,
        fromAgent: params.fromAgent,
        deliveryMode: params.deliveryMode
      },
      () => ({
        facts: {
          send: copyJournalCurrentWorkAuthority(
            captureHostStructuredAgentSessionWork(
              { store: env.recordStore, sessions },
              STEERING_SESSION_ID,
              journal
            )
          )
        },
        custody: () => 'owed'
      })
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: send-admission returns JournalSendAdmissionResult.
    const result = commit.value as JournalSendAdmissionResult
    if (result.kind !== 'admitted') {
      throw new Error(`unexpected send-admission result: ${result.kind}`)
    }
    if ('queued' in result.value) {
      return { kind: 'queued', clientMessageId }
    }
    notifyMessageAdmitted({
      sessionId: STEERING_SESSION_ID,
      workspaceId: STEERING_WORKTREE_ID,
      clientMessageId,
      body: params.body,
      joinsRunningTurn: false
    })
    await startTurnForSubmission(clientMessageId)
    return { kind: 'sent', clientMessageId }
  }

  let serializeTail = Promise.resolve()
  const serialize = <T>(_sessionId: string, task: () => Promise<T>): Promise<T> => {
    const next = serializeTail.then(task)
    serializeTail = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  const logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
  const pendingTurnEnds = new Set<Promise<unknown>>()
  const trackTurnEnd = <T>(promise: Promise<T>): Promise<T> => {
    pendingTurnEnds.add(promise)
    void promise.finally(() => pendingTurnEnds.delete(promise))
    return promise
  }
  const settleTurnEnds = async () => {
    await flushMicrotasks()
    while (pendingTurnEnds.size > 0) {
      await Promise.all(pendingTurnEnds)
      await flushMicrotasks()
    }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat host implements only the methods exercised by ExternalConversationSeam.
  const chat = {
    deps: {
      store: {
        getConversation: (id: string) =>
          id === STEERING_SESSION_ID ? { currentFence: fence } : null
      }
    },
    send: async (
      _caller: unknown,
      input: {
        envelope: { clientOperationId: string }
        body: AgentJournalMessageItem
        delivery?: 'queue-if-active'
        personsMessage?: true
        beforeRun?: () => void
      }
    ) => {
      input.beforeRun?.()
      const deliveryMode = input.delivery === 'queue-if-active' ? 'queue' : 'steer'
      const fromPerson = input.personsMessage === true
      const admitted = await submitViaSendAdmission({
        clientMessageId: input.envelope.clientOperationId,
        body: input.body,
        deliveryMode,
        fromPerson,
        fromAgent: !fromPerson && input.body.from !== undefined
      })
      return {
        ok: true as const,
        value:
          admitted.kind === 'sent'
            ? {
                clientMessageId: admitted.clientMessageId,
                submission: { dispatchState: 'accepted' }
              }
            : {
                clientMessageId: admitted.clientMessageId,
                queued: { messageId: admitted.clientMessageId, state: 'waiting' }
              }
      }
    },
    conversation: async () => ({ journal: { queuedMessages: { returned: async () => [] } } }),
    publishedWork: (id: string) =>
      id === STEERING_SESSION_ID
        ? { working: currentRow?.state === 'working', activeTurnOpener, actionablePrompts: [] }
        : undefined,
    subscribeTurnCompletions: (sub: { emit: TurnCompletionEmit }) => {
      completionListeners.add(sub.emit)
      return () => completionListeners.delete(sub.emit)
    },
    journalReads: async () => ({
      ...journal.reads,
      operationWindow: (...args: Parameters<typeof journal.reads.operationWindow>) =>
        trackTurnEnd(journal.reads.operationWindow(...args)),
      turnAttribution: (...args: Parameters<typeof journal.reads.turnAttribution>) =>
        trackTurnEnd(journal.reads.turnAttribution(...args)),
      canonicalItemIds: (...args: Parameters<typeof journal.reads.canonicalItemIds>) =>
        trackTurnEnd(journal.reads.canonicalItemIds(...args))
    })
  } as unknown as ConversationChat

  const host: ExternalConversationHost = {
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
    bots: {
      refusal: () => null,
      open: async () => ({
        worktreeId: STEERING_WORKTREE_ID,
        sessionId: STEERING_SESSION_ID,
        agent: 'claude'
      }),
      workLinks: async () => []
    },
    workers: { read: async () => new Map() }
  }

  const baseFill = conversationReplyFill(
    () => env.recordStore.connectorReplies(),
    () => {}
  )
  const fill: ConversationReplyFill = (turn) => trackTurnEnd(baseFill(turn))

  const createSeamAndMirror = () => {
    let nextSeam!: ExternalConversationSeam
    const nextMirror: SlackMirror = env.createMirror((event) => nextSeam.tellTurnEnd(event))
    nextSeam = new ExternalConversationSeam({
      store: env.linkStore,
      receipts: new DeliveryReceipts(() => env.orchDb),
      onWorkspaceRemoved: () => () => {},
      readHookRow: (key) => (key === STEERING_PANE_KEY ? currentRow : null),
      onAgentPaneChange: (listener) => {
        paneListeners.add(listener)
        return () => paneListeners.delete(listener)
      },
      replyFill: () => fill,
      slackMirror: () => nextMirror,
      actsForOf: () => 'owner',
      promptsAudience: () => true
    })
    const releaseWatch = nextSeam.watch(host, (event) => {
      if (event.kind !== 'snapshot') {
        events.push(event)
      }
    })
    return { seam: nextSeam, slackMirror: nextMirror, release: releaseWatch }
  }

  const createWiredQueued = () =>
    wireStructuredAgentSessionQueuedMessages(
      sessions,
      () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test wiring supplies only the context fields read by wireStructuredAgentSessionQueuedMessages.
        ({
          deps: {
            store: env.recordStore,
            adapter: { steeringMode: () => (options.mailJoinsTurn ? 'steer' : 'queue') },
            agents: {
              capabilities: () => ({ steering: options.mailJoinsTurn ? 'steer' : 'queue' })
            },
            conversationMailBinding: (sessionId: string) =>
              externalConversationMailBinding(seam, slackMirror, sessionId),
            queuedAgentMessageOwed: () => 'owed',
            onMessageAdmitted: (message: AdmittedMessage) => {
              claimedInDrain.push({
                clientMessageId: message.clientMessageId,
                steer: message.joinsRunningTurn,
                body: message.body
              })
              notifyMessageAdmitted(message)
            },
            isProviderSwitchReleased: () => false,
            logger
          },
          serialize,
          readStopping: async () => false,
          wakeDelivery: () => {}
        }) as unknown as StructuredAgentSessionMutationContext
    )

  let { seam, slackMirror, release } = createSeamAndMirror()
  let queued = createWiredQueued()

  registerRigCleanup(async () => {
    queued.drain.dispose()
    release()
    seam.dispose('connectors_disabled')
    env.orchDb.close()
    await journal.close()
  })

  const runDrain = async () => {
    const before = claimedInDrain.length
    queued.drain.schedule(STEERING_SESSION_ID)
    await serializeTail
    await flushMicrotasks()
    const newlyClaimed = claimedInDrain.slice(before)
    for (const claimed of newlyClaimed) {
      await (claimed.steer
        ? acceptSteeredSubmission(claimed.clientMessageId)
        : startTurnForSubmission(claimed.clientMessageId))
    }
    return newlyClaimed
  }

  const deliverMail = async (body: AgentJournalMessageItem) => {
    const admitted = await submitViaSendAdmission({
      body,
      deliveryMode: 'queue',
      fromPerson: false,
      fromAgent: true
    })
    return { admitted, drained: await runDrain() }
  }

  const sendOwnerMessage = async (text: string) => {
    const admitted = await submitViaSendAdmission({
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
      deliveryMode: 'steer',
      fromPerson: true,
      fromAgent: false
    })
    await flushMicrotasks()
    return { admitted, drained: await runDrain() }
  }

  const deliverSlackMessage = async (deliveryId: string, text: string) => {
    const result = await seam.send(host, STEERING_THREAD, deliveryId, {
      text,
      reply: { account: 'acct-test-1' }
    })
    await runDrain()
    return result
  }

  const endActiveTurn = async (assistantText: string) => {
    if (!activeTurn) {
      throw new Error('no active turn to end')
    }
    const turn = activeTurn
    const at = env.tick()
    await journal.appendItem(
      { provider: 'claude', sessionId: STEERING_SESSION_ID, uuid: `assistant-${turn.turnId}` },
      {
        kind: 'message',
        role: 'assistant',
        state: 'completed',
        blocks: [{ type: 'text', text: assistantText }]
      },
      { fence, ownerFence: fence, turnScope: { kind: 'turn', turnItemId: turn.turnItemId } }
    )
    await journal.appendItem(
      turn.turnIdentity,
      {
        kind: 'turn',
        turnId: turn.turnId,
        state: 'completed',
        outcome: 'success',
        startedAt: at - 500,
        userItemId: agentJournalSubmissionKey(turn.openerClientMessageId)
      },
      { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    const cursor = journal.cursor()
    activeTurn = null
    activeTurnOpener = null
    currentRow = statusRow('done', at)
    completionListeners.forEach((emit) =>
      emit({
        type: 'completion',
        completion: {
          scope: STEERING_SCOPE,
          sessionId: STEERING_SESSION_ID,
          turnId: turn.turnId,
          outcome: 'success',
          completedAt: at,
          journalCursor: cursor
        }
      })
    )
    await settleTurnEnds()
    return { turnId: turn.turnId, drainedAfter: await runDrain() }
  }

  const restartHost = async () => {
    const priorTurn = activeTurn
    queued.drain.dispose()
    release()
    seam.dispose('connectors_disabled')
    if (priorTurn) {
      await journal.appendItem(
        priorTurn.turnIdentity,
        {
          kind: 'turn',
          turnId: priorTurn.turnId,
          state: 'interrupted',
          startedAt: env.tick() - 500,
          userItemId: agentJournalSubmissionKey(priorTurn.openerClientMessageId)
        },
        { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
    await journal.close()
    activeTurn = null
    activeTurnOpener = null
    currentRow = statusRow('done', env.tick())
    const next = await env.reserveAndProve(fence, '2')
    fence = next.fence
    record = next.record
    journal = await env.openJournal()
    installSession('gen-2')
    const rebuilt = createSeamAndMirror()
    seam = rebuilt.seam
    slackMirror = rebuilt.slackMirror
    release = rebuilt.release
    queued = createWiredQueued()
    return runDrain()
  }

  const threadDeliverables = async () => {
    const outbox = (await env.recordStore.connectorReplies().read(STEERING_SESSION_ID))
      .filter((row) => row.fill?.outcome === 'answered')
      .map((row) => ({ deliveryId: row.deliveryId, prose: row.fill?.prose ?? '' }))
    const turnEndedWithMessage = events
      .filter(
        (event): event is Extract<ConversationEvent, { kind: 'turn-ended' }> =>
          event.kind === 'turn-ended' && typeof event.lastAssistantMessage === 'string'
      )
      .map((event) => ({ origin: event.origin, message: event.lastAssistantMessage! }))
    return {
      turnEvents: events
        .filter((e) => e.kind === 'turn-started' || e.kind === 'turn-ended')
        .map((e) =>
          e.kind === 'turn-started'
            ? { kind: e.kind, deliveryId: e.deliveryId ?? null }
            : {
                kind: e.kind,
                origin: e.origin ?? null,
                stateOnly: e.stateOnly ?? false,
                lastAssistantMessage: e.lastAssistantMessage ?? null
              }
        ),
      outbox,
      turnEndedWithMessage,
      waitingQueueCount: journal.queuedMessages.waitingCount(),
      lastTurnMeta: env.lastTurnMeta(),
      mirrorPostsCount: env.mirrorPosts.length
    }
  }

  return {
    buildWorkerReportBody: env.buildWorkerReportBody,
    buildUnrelatedItemMailBody: env.buildUnrelatedItemMailBody,
    deliverMail,
    sendOwnerMessage,
    deliverSlackMessage,
    endActiveTurn,
    restartHost,
    threadDeliverables
  }
}

describe('audience-matched mid-turn mail steering for linked threads', () => {
  it('holds a thread report during an Orca turn and delivers it to Slack on its own turn', async () => {
    const rig = await createMailSteeringRig({ mailJoinsTurn: true })
    const itemMail = rig.buildUnrelatedItemMailBody('item-101')
    const report = rig.buildWorkerReportBody('PR #1042')
    expect(isConversationReport(itemMail)).toBe(false)
    expect(isConversationReport(report)).toBe(true)

    expect((await rig.deliverMail(itemMail)).admitted.kind).toBe('sent')

    const reportDelivery = await rig.deliverMail(report)
    expect(reportDelivery.admitted.kind).toBe('queued')
    expect(reportDelivery.drained).toHaveLength(0)
    expect((await rig.threadDeliverables()).lastTurnMeta).toBe('orca')

    const firstEnd = await rig.endActiveTurn('Handled item-101 privately.')
    expect(firstEnd.drainedAfter).toHaveLength(1)
    expect(firstEnd.drainedAfter[0]?.steer).toBe(false)

    await rig.endActiveTurn('PR #1042 is ready for review.')
    const out = await rig.threadDeliverables()
    expect(out.turnEvents).toEqual([
      { kind: 'turn-started', deliveryId: null },
      {
        kind: 'turn-ended',
        origin: 'delivery',
        stateOnly: false,
        lastAssistantMessage: 'PR #1042 is ready for review.'
      }
    ])
    expect(out.outbox).toEqual([])
    expect(out.lastTurnMeta).toBe('conversation')
  })

  it('holds unrelated Orca mail during a Slack turn while keeping shared home DM report merges', async () => {
    const rig = await createMailSteeringRig({ mailJoinsTurn: true })
    expect((await rig.deliverSlackMessage('d-slack-1', 'Any update on deploy?')).outcome).toBe(
      'accepted'
    )

    const itemDelivery = await rig.deliverMail(rig.buildUnrelatedItemMailBody('item-202'))
    expect(itemDelivery.admitted.kind).toBe('queued')
    expect(itemDelivery.drained).toHaveLength(0)

    const firstEnd = await rig.endActiveTurn('Deploy looks good.')
    expect(firstEnd.drainedAfter).toHaveLength(1)
    expect(firstEnd.drainedAfter[0]?.steer).toBe(false)

    await rig.endActiveTurn('Private item-202 roadmap detail noted.')
    const out = await rig.threadDeliverables()
    expect(out.outbox).toEqual([{ deliveryId: 'd-slack-1', prose: 'Deploy looks good.' }])
    expect(out.turnEndedWithMessage).toEqual([])

    const sharedRig = await createMailSteeringRig({ mailJoinsTurn: true, linkKind: 'bot-chat' })
    expect((await sharedRig.deliverSlackMessage('d-dm-1', 'Check status please')).outcome).toBe(
      'accepted'
    )

    const dmReport = await sharedRig.deliverMail(sharedRig.buildWorkerReportBody('PR #1043'))
    expect(dmReport.admitted.kind).toBe('queued')
    expect(dmReport.drained).toHaveLength(1)
    expect(dmReport.drained[0]?.steer).toBe(true)

    await sharedRig.endActiveTurn('Status is green and PR #1043 is ready.')
    const sharedOut = await sharedRig.threadDeliverables()
    expect(sharedOut.outbox).toEqual([
      { deliveryId: 'd-dm-1', prose: 'Status is green and PR #1043 is ready.' }
    ])
    expect(sharedOut.turnEndedWithMessage).toEqual([])
  })

  it('merges same-thread mail and owner steers into a thread turn while holding unrelated Orca mail', async () => {
    const rig = await createMailSteeringRig({ mailJoinsTurn: true })
    expect((await rig.deliverSlackMessage('d-slack-merge', 'Any update on deploy?')).outcome).toBe(
      'accepted'
    )

    const itemDelivery = await rig.deliverMail(rig.buildUnrelatedItemMailBody('item-303'))
    expect(itemDelivery.admitted.kind).toBe('queued')
    expect(itemDelivery.drained).toHaveLength(0)

    const reportDelivery = await rig.deliverMail(rig.buildWorkerReportBody('PR #1044'))
    expect(reportDelivery.drained).toHaveLength(1)
    expect(reportDelivery.drained[0]?.steer).toBe(true)
    expect(isConversationReport(reportDelivery.drained[0]!.body)).toBe(true)

    const ownerSteer = await rig.sendOwnerMessage('Also double-check the migration notes.')
    expect(ownerSteer.drained).toHaveLength(1)
    expect(ownerSteer.drained[0]?.steer).toBe(true)
    expect(ownerSteer.drained[0]?.body.blocks[0]).toEqual({
      type: 'text',
      text: 'Also double-check the migration notes.'
    })

    const firstEnd = await rig.endActiveTurn('Deploy, PR #1044, and migration notes all look good.')
    expect(firstEnd.drainedAfter).toHaveLength(1)
    expect(firstEnd.drainedAfter[0]?.steer).toBe(false)
    expect(isConversationReport(firstEnd.drainedAfter[0]!.body)).toBe(false)

    await rig.endActiveTurn('Handled item-303 privately.')
    const out = await rig.threadDeliverables()
    expect(out.outbox).toEqual([
      {
        deliveryId: 'd-slack-merge',
        prose: 'Deploy, PR #1044, and migration notes all look good.'
      }
    ])
    expect(out.turnEndedWithMessage).toEqual([])
  })

  it('routes a Slack-mirrored owner turn through real runtime wiring without leaking Orca mail', async () => {
    const rig = await createMailSteeringRig({ mailJoinsTurn: true, mirror: true })

    const ownerTurn = await rig.sendOwnerMessage('Can we ship the migration today?')
    expect(ownerTurn.admitted.kind).toBe('sent')

    const itemDelivery = await rig.deliverMail(rig.buildUnrelatedItemMailBody('item-404'))
    expect(itemDelivery.admitted.kind).toBe('queued')
    expect(itemDelivery.drained).toHaveLength(0)

    const reportDelivery = await rig.deliverMail(rig.buildWorkerReportBody('PR #1048'))
    expect(reportDelivery.admitted.kind).toBe('queued')
    expect(reportDelivery.drained).toHaveLength(1)
    expect(reportDelivery.drained[0]?.steer).toBe(true)
    expect(isConversationReport(reportDelivery.drained[0]!.body)).toBe(true)

    const mirroredEnd = await rig.endActiveTurn('Yes, migration and PR #1048 are ready.')
    expect(mirroredEnd.drainedAfter).toHaveLength(1)
    expect(mirroredEnd.drainedAfter[0]?.steer).toBe(false)
    expect(isConversationReport(mirroredEnd.drainedAfter[0]!.body)).toBe(false)

    await rig.endActiveTurn('Handled item-404 privately.')
    const out = await rig.threadDeliverables()
    expect(out.mirrorPostsCount).toBe(1)
    expect(out.turnEndedWithMessage).toEqual([
      { origin: 'local', message: 'Yes, migration and PR #1048 are ready.' }
    ])
  })

  it('keeps non-steering agents queueing all mail while steering agents isolate cross-audience mail', async () => {
    const nonSteering = await createMailSteeringRig({ mailJoinsTurn: false })
    expect(
      (await nonSteering.deliverSlackMessage('d-slack-queue', 'Any update on deploy?')).outcome
    ).toBe('accepted')

    const reportDelivery = await nonSteering.deliverMail(
      nonSteering.buildWorkerReportBody('PR #1045')
    )
    expect(reportDelivery.admitted.kind).toBe('queued')
    expect(reportDelivery.drained).toHaveLength(0)

    const firstEnd = await nonSteering.endActiveTurn('Deploy looks good.')
    expect(firstEnd.drainedAfter).toHaveLength(1)
    expect(firstEnd.drainedAfter[0]?.steer).toBe(false)

    await nonSteering.endActiveTurn('PR #1045 is ready for review.')
    const nonSteeringOut = await nonSteering.threadDeliverables()
    expect(nonSteeringOut.outbox).toEqual([
      { deliveryId: 'd-slack-queue', prose: 'Deploy looks good.' }
    ])
    expect(nonSteeringOut.turnEndedWithMessage).toEqual([
      { origin: 'delivery', message: 'PR #1045 is ready for review.' }
    ])

    for (const linkKind of ['bot', 'plain'] as const) {
      const steering = await createMailSteeringRig({ mailJoinsTurn: true, linkKind })
      expect(
        (await steering.deliverMail(steering.buildWorkerReportBody('PR #1046'))).admitted.kind
      ).toBe('sent')

      const crossMail = await steering.deliverMail(steering.buildUnrelatedItemMailBody('item-505'))
      expect(crossMail.admitted.kind).toBe('queued')
      expect(crossMail.drained).toHaveLength(0)

      const reportEnd = await steering.endActiveTurn('PR #1046 is ready for review.')
      expect(reportEnd.drainedAfter).toHaveLength(1)
      expect(reportEnd.drainedAfter[0]?.steer).toBe(false)
      await steering.endActiveTurn('Handled item-505 privately.')

      const steeringOut = await steering.threadDeliverables()
      expect(steeringOut.turnEndedWithMessage).toEqual([
        { origin: 'delivery', message: 'PR #1046 is ready for review.' }
      ])
    }
  })

  it('preserves a held thread report across restart and delivers it to Slack after recovery', async () => {
    const rig = await createMailSteeringRig({ mailJoinsTurn: true })
    expect((await rig.deliverMail(rig.buildUnrelatedItemMailBody('item-606'))).admitted.kind).toBe(
      'sent'
    )

    const reportDelivery = await rig.deliverMail(rig.buildWorkerReportBody('PR #1047'))
    expect(reportDelivery.admitted.kind).toBe('queued')
    expect(reportDelivery.drained).toHaveLength(0)
    expect((await rig.threadDeliverables()).waitingQueueCount).toBe(1)

    const drainedAfterRestart = await rig.restartHost()
    expect(drainedAfterRestart).toHaveLength(1)
    expect(drainedAfterRestart[0]?.steer).toBe(false)
    expect(isConversationReport(drainedAfterRestart[0]!.body)).toBe(true)

    await rig.endActiveTurn('PR #1047 is ready for review after restart.')
    const out = await rig.threadDeliverables()
    expect(out.turnEvents).toEqual([
      { kind: 'turn-started', deliveryId: null },
      {
        kind: 'turn-ended',
        origin: 'delivery',
        stateOnly: false,
        lastAssistantMessage: 'PR #1047 is ready for review after restart.'
      }
    ])
    expect(out.waitingQueueCount).toBe(0)
    expect(out.lastTurnMeta).toBe('conversation')
  })
})
