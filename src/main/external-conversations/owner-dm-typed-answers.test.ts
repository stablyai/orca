import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { LarkStateStore } from '../lark/lark-state-store'
import { runtimeLarkOwnerDmChats } from '../runtime/integrations/lark-owner-dm-chats'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/dispatch-row-writer'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import type { ConversationChat } from './external-conversation-chat'
import { createRealSeamHarness, HOME_CHAT_ID } from './local-dm-own-chats.test-fixture'
import {
  makeScoutBot,
  ownerDmRegressionContext,
  WORKTREE_ID
} from './owner-dm-regression.test-fixture'

const APP_ID = 'cli_a1b2c3d4e5f60021'
const APP_SECRET = 'sec_review5_g2_0021'
const BOT_OPEN_ID = 'ou_bot_review5_g2'
const OWNER_OPEN_ID = 'ou_owner_g2'
const OWNER_CHAT_ID = 'oc_owner_g2'

type CompletionListener = Parameters<ConversationChat['subscribeTurnCompletions']>[0]

function makeFreeTextQuestion(itemId: string, question: string): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: 90,
    observedAt: 1_700_000_005_000,
    body: {
      kind: 'question',
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null },
      question,
      options: [],
      freeTextQuestionId: 'q_free_1'
    }
  }
}

function makeMultiSelectQuestion(itemId: string, question: string): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: 91,
    observedAt: 1_700_000_005_000,
    body: {
      kind: 'question',
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null },
      question,
      options: [],
      questions: [
        {
          id: 'q_multi_1',
          question,
          multiSelect: true,
          freeTextQuestionId: 'q_multi_1',
          options: [
            { id: 'opt_1', label: 'Alpha' },
            { id: 'opt_2', label: 'Beta' }
          ]
        }
      ]
    }
  }
}

async function setupTypedAnswerHarness(cleanups: (() => void | Promise<void>)[], selected: string) {
  const bot = makeScoutBot()
  bot.chatSessionId = HOME_CHAT_ID
  bot.larkApps = [{ appId: APP_ID, region: 'lark', ownerOpenId: OWNER_OPEN_ID }]

  let active: LarkHostService | null = null
  const h = createRealSeamHarness(bot, () => active?.repliesFilled())
  cleanups.push(() => h.close(), h.installChatHost())
  h.addOwnerChat(selected)

  const chat = h.host.chat!.current()!
  const promptsBySession = new Map<string, AgentJournalRenderItem[]>()
  const capturedListeners = new Set<CompletionListener>()
  const promptResponses: {
    callerKey: string
    sessionId: string
    kind: string
    itemId: string
    answers?: unknown
    optionId?: unknown
  }[] = []

  const origSubscribe = chat.subscribeTurnCompletions.bind(chat)
  chat.subscribeTurnCompletions = (listener: CompletionListener) => {
    capturedListeners.add(listener)
    const release = origSubscribe(listener)
    return () => {
      capturedListeners.delete(listener)
      release()
    }
  }

  const origPublishedWork = chat.publishedWork.bind(chat)
  chat.publishedWork = (sessionId) => {
    const work = origPublishedWork(sessionId)
    return work && { ...work, actionablePrompts: promptsBySession.get(sessionId) ?? [] }
  }
  const currentWork = chat.currentWork.bind(chat)
  chat.currentWork = async (sessionId) => {
    const work = await currentWork(sessionId)
    if (!work) {
      throw new Error('observed work unavailable')
    }
    const prompts = promptsBySession.get(sessionId) ?? []
    return Object.assign(work, {
      working: () => true,
      hasActionablePrompt: () => prompts.length > 0,
      actionablePrompts: () => prompts
    })
  }
  const respond = chat.mutations.respondToPrompt.bind(chat.mutations)
  chat.mutations.respondToPrompt = async (caller, params) => {
    promptResponses.push({
      callerKey: caller.callerKey,
      sessionId: params.envelope.sessionId,
      kind: params.kind,
      itemId: params.itemId,
      answers: 'answers' in params ? params.answers : undefined,
      optionId: 'optionId' in params ? params.optionId : undefined
    })
    promptsBySession.delete(params.envelope.sessionId)
    return respond(caller, params)
  }

  const raisePrompt = (sessionId: string, item: AgentJournalRenderItem) => {
    h.setBusy(sessionId, true)
    promptsBySession.set(sessionId, [item])
    capturedListeners.forEach((l) =>
      l.emit({
        type: 'prompt',
        prompt: {
          sessionId,
          promptId: item.itemId,
          scope: {
            executionHostId: 'local',
            wslDistro: null,
            workspaceId: WORKTREE_ID,
            workspaceKind: 'folder'
          },
          raisedAt: h.getNow()
        }
      })
    )
  }

  const server = new FakeLarkServer()
  server.registerApp({
    appId: APP_ID,
    appSecret: APP_SECRET,
    botOpenId: BOT_OPEN_ID,
    botName: 'ScoutG2'
  })
  await server.start()
  cleanups.push(() => server.close())

  const credStore = new LarkCredentialStore(join(h.dir, 'lark-apps.enc'))
  await credStore.saveApp({
    appId: APP_ID,
    appSecret: APP_SECRET,
    region: 'lark',
    botId: bot.id,
    ownerOpenId: OWNER_OPEN_ID,
    botOpenId: BOT_OPEN_ID,
    botName: 'ScoutG2'
  })
  const stateStore = new LarkStateStore(join(h.dir, 'lark-state.json'))
  const svc = new LarkHostService({
    userDataPath: h.dir,
    getBots: () => [bot],
    seam: () => h.seam,
    host: () => h.host,
    ownerDmChats: runtimeLarkOwnerDmChats(h.ownerDmRuntime),
    credentialStore: credStore,
    stateStore,
    replyJournal: () => h.replyJournal,
    isEnabled: () => true,
    domainOverride: server.baseUrl,
    now: h.getNow
  })
  active = svc
  await svc.start()
  cleanups.push(async () => {
    svc.stop()
    await stateStore.flush()
  })
  await server.waitForClient(APP_ID)

  const answerCalls: {
    externalId: string
    promptId: string
    answer: unknown
    deliveryId?: string
    replyAccount?: string
  }[] = []
  const origAnswer = h.seam.answer.bind(h.seam)
  vi.spyOn(h.seam, 'answer').mockImplementation(async (host, key, promptId, answer, meta) => {
    answerCalls.push({
      externalId: key.externalId,
      promptId,
      answer,
      deliveryId: meta?.deliveryId,
      replyAccount: meta?.reply?.account
    })
    return origAnswer(host, key, promptId, answer, meta)
  })

  const typedAnswerOutcomes: { messageId: string; text: string; result: boolean }[] = []
  const origAnsweredByTyping = svc.bridge.answeredByTyping
  svc.bridge.answeredByTyping = async (routed) => {
    const result = await origAnsweredByTyping(routed)
    typedAnswerOutcomes.push({
      messageId: routed.event.messageId,
      text: routed.text,
      result
    })
    return result
  }

  let inboundTime = h.getNow()
  const pushOwnerDm = (messageId: string, text: string, extra: Record<string, unknown> = {}) => {
    const postedTimes = server.ops.map(
      (op) => Number(svc.router.promptCards.find(`${APP_ID}:${op.messageId}`)?.sentAt) || 0
    )
    inboundTime = Math.max(inboundTime + 1, ...postedTimes.map((value) => value + 1))
    return server.pushEvent(APP_ID, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: OWNER_OPEN_ID }, sender_type: 'user' },
      message: {
        message_id: messageId,
        chat_id: OWNER_CHAT_ID,
        chat_type: 'p2p',
        message_type: 'text',
        create_time: String(inboundTime),
        content: JSON.stringify({ text }),
        ...extra
      }
    })
  }

  const sessionDeliveries = (sessionId: string) =>
    h.messages(sessionId).map((m) =>
      m.body.kind === 'message'
        ? {
            deliveryId: m.body.connectorDelivery?.deliveryId ?? null,
            account: m.body.connectorDelivery?.account ?? null,
            externalId: m.body.connectorDelivery?.conversation.externalId ?? null
          }
        : null
    )

  return {
    bot,
    h,
    server,
    svc,
    raisePrompt,
    promptResponses,
    answerCalls,
    typedAnswerOutcomes,
    pushOwnerDm,
    sessionDeliveries
  }
}

describe('Lark owner DM typed answers', () => {
  const { cleanups } = ownerDmRegressionContext()
  for (const mode of ['independent', 'home', 'session'] as const) {
    for (const multi of [false, true]) {
      it.each([false, true])(
        `answers ${mode} ${multi ? 'multi-select' : 'free text'} once; quote=%s`,
        async (quote) => {
          const selected = testOrcaSessionId('00002002')
          const t = await setupTypedAnswerHarness(cleanups, selected)
          await t.svc.ownerDmSettings(
            t.bot.id,
            APP_ID,
            mode === 'session' ? { mode, sessionId: selected } : { mode }
          )
          const session =
            mode === 'home'
              ? HOME_CHAT_ID
              : mode === 'session'
                ? selected
                : testOrcaSessionId('00000001')
          await t.pushOwnerDm('om_open', 'Start a question')
          await vi.waitFor(() => expect(t.sessionDeliveries(session)).toHaveLength(1))
          const externalId = t.h.seam.linkForSession(session)!.externalId
          t.raisePrompt(
            session,
            multi
              ? makeMultiSelectQuestion('prompt_supported', 'Choose a color')
              : makeFreeTextQuestion('prompt_supported', 'Choose a color')
          )
          await vi.waitFor(() =>
            expect(t.svc.router.promptCards.awaitingWords(externalId)).toBeDefined()
          )
          const card = t.server.ops.find(
            (op) => op.kind === 'send' && op.content?.includes('Choose a color')
          )!
          expect(card).toBeDefined()
          const answer = multi ? '1, 2' : 'Blue'
          const extra = quote ? { parent_id: card.messageId, root_id: card.messageId } : {}
          await t.pushOwnerDm('om_answer', answer, extra)
          await vi.waitFor(() => expect(t.promptResponses).toHaveLength(1))
          expect(t.promptResponses[0]).toMatchObject({
            sessionId: session,
            kind: 'question',
            itemId: 'prompt_supported'
          })
          expect(t.promptResponses[0]?.answers).toEqual([
            { questionId: multi ? 'q_multi_1' : 'q_free_1', optionIds: [], other: answer }
          ])
          expect(t.answerCalls[0]).toMatchObject({
            externalId,
            replyAccount: mode === 'independent' ? `lark:${APP_ID}` : `lark-owner-dm:${APP_ID}`
          })
          await vi.waitFor(() =>
            expect(
              t.server.ops.filter(
                (op) =>
                  op.kind === 'patch' &&
                  op.messageId === card.messageId &&
                  op.content?.includes('Answered here')
              )
            ).toHaveLength(1)
          )
          await t.pushOwnerDm('om_answer', answer, extra)
          await t.pushOwnerDm('om_followup', 'An ordinary new request')
          await vi.waitFor(() => expect(t.sessionDeliveries(session)).toHaveLength(2))
          expect(t.sessionDeliveries(session).map((row) => row?.deliveryId)).toEqual([
            'om_open',
            'om_followup'
          ])
          expect(t.promptResponses).toHaveLength(1)
          expect(t.svc.router.promptCards.awaitingWords(externalId)).toBeUndefined()
        }
      )
    }
  }
  it.each(['unpair', 'rebind', 'target'])(
    'refuses an in-flight typed answer after %s without creating another turn',
    async (change) => {
      const selected = testOrcaSessionId('00002012')
      const t = await setupTypedAnswerHarness(cleanups, selected)
      await t.svc.ownerDmSettings(t.bot.id, APP_ID, { mode: 'session', sessionId: selected })
      await t.pushOwnerDm('om_open', 'Start')
      await vi.waitFor(() => expect(t.sessionDeliveries(selected)).toHaveLength(1))
      const externalId = t.h.seam.linkForSession(selected)!.externalId
      t.raisePrompt(selected, makeFreeTextQuestion('prompt_guarded', 'A guarded question'))
      await vi.waitFor(() =>
        expect(t.svc.router.promptCards.awaitingWords(externalId)).toBeDefined()
      )
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const chat = t.h.host.chat!.current()!
      const current = chat.currentWork.bind(chat)
      vi.spyOn(chat, 'currentWork').mockImplementationOnce(async (...args) => {
        entered.resolve()
        await release.promise
        return current(...args)
      })
      const answering = t.pushOwnerDm('om_answer', 'Blue')
      await entered.promise
      if (change === 'target') {
        await t.svc.ownerDmSettings(t.bot.id, APP_ID, { mode: 'independent' })
      } else {
        await t.svc.updateAppMetadata(APP_ID, { ownerOpenId: undefined })
        if (change === 'rebind') {
          await t.svc.updateAppMetadata(APP_ID, { ownerOpenId: OWNER_OPEN_ID })
        }
      }
      release.resolve()
      await answering
      await vi.waitFor(() =>
        expect(t.typedAnswerOutcomes.find((row) => row.messageId === 'om_answer')?.result).toBe(
          true
        )
      )
      expect(t.promptResponses).toEqual([])
      expect(t.sessionDeliveries(selected).map((row) => row?.deliveryId)).toEqual(['om_open'])
      expect(t.h.messages(testOrcaSessionId('00000001'))).toEqual([])
      expect(t.server.ops.some((op) => op.content?.includes('Answered here'))).toBe(false)
    }
  )

  it('keeps an explicit DM topic question isolated from the selected question', async () => {
    const selected = testOrcaSessionId('00002013')
    const t = await setupTypedAnswerHarness(cleanups, selected)
    await t.svc.ownerDmSettings(t.bot.id, APP_ID, { mode: 'session', sessionId: selected })
    await t.pushOwnerDm('om_selected_open', 'Start selected')
    await vi.waitFor(() => expect(t.sessionDeliveries(selected)).toHaveLength(1))
    const selectedId = t.h.seam.linkForSession(selected)!.externalId
    t.raisePrompt(selected, makeFreeTextQuestion('selected_question', 'Selected question'))
    await vi.waitFor(() => expect(t.svc.router.promptCards.awaitingWords(selectedId)).toBeDefined())
    const selectedCard = t.server.ops.find(
      (op) => op.kind === 'send' && op.content?.includes('Selected question')
    )!
    const topic = { thread_id: 'omt_owner_topic', root_id: 'om_topic_root' }
    await t.pushOwnerDm('om_topic_open', 'Start topic', topic)
    const topicSession = testOrcaSessionId('00000001')
    await vi.waitFor(() => expect(t.sessionDeliveries(topicSession)).toHaveLength(1))
    const topicId = t.h.seam.linkForSession(topicSession)!.externalId
    expect(topicId).toBe(`${APP_ID}:omt_owner_topic`)
    await t.pushOwnerDm('om_topic_quote', 'An ordinary topic quote', {
      ...topic,
      parent_id: selectedCard.messageId
    })
    await vi.waitFor(() => expect(t.sessionDeliveries(topicSession)).toHaveLength(2))
    expect(t.promptResponses).toEqual([])
    t.raisePrompt(topicSession, makeFreeTextQuestion('topic_question', 'Topic question'))
    await vi.waitFor(() => expect(t.svc.router.promptCards.awaitingWords(topicId)).toBeDefined())
    await t.pushOwnerDm('om_topic_answer', 'Purple', { ...topic, parent_id: topic.root_id })
    await vi.waitFor(() => expect(t.promptResponses).toHaveLength(1))
    expect(t.promptResponses[0]).toMatchObject({
      sessionId: topicSession,
      itemId: 'topic_question',
      answers: [{ questionId: 'q_free_1', optionIds: [], other: 'Purple' }]
    })
    expect(t.answerCalls[0]).toMatchObject({ externalId: topicId, replyAccount: `lark:${APP_ID}` })
    expect(t.sessionDeliveries(topicSession)).toHaveLength(2)
    expect(t.svc.router.promptCards.awaitingWords(selectedId)).toBeDefined()
  })

  it('does not interpret ordinary text as an answer to an unsupported question format', async () => {
    const selected = testOrcaSessionId('00002014')
    const t = await setupTypedAnswerHarness(cleanups, selected)
    await t.svc.ownerDmSettings(t.bot.id, APP_ID, { mode: 'session', sessionId: selected })
    await t.pushOwnerDm('om_open', 'Start')
    await vi.waitFor(() => expect(t.sessionDeliveries(selected)).toHaveLength(1))
    const item = makeMultiSelectQuestion('unsupported_question', 'Two questions')
    if (item.body.kind !== 'question') {
      throw new Error('expected question')
    }
    item.body.questions = [
      { id: 'q1', question: 'First question', multiSelect: false, options: [] },
      { id: 'q2', question: 'Second question', multiSelect: false, options: [] }
    ]
    t.raisePrompt(selected, item)
    await vi.waitFor(() =>
      expect(t.server.ops.some((op) => op.content?.includes('Answer in Orca'))).toBe(true)
    )
    await t.pushOwnerDm('om_ordinary', 'Ordinary followup')
    await vi.waitFor(() => expect(t.sessionDeliveries(selected)).toHaveLength(2))
    expect(t.promptResponses).toEqual([])
    expect(t.typedAnswerOutcomes.find((row) => row.messageId === 'om_ordinary')?.result).toBe(false)
  })
  it('keeps an accepted answer but does not update its question card after unpairing', async () => {
    const selected = testOrcaSessionId('00002015')
    const t = await setupTypedAnswerHarness(cleanups, selected)
    await t.svc.ownerDmSettings(t.bot.id, APP_ID, { mode: 'session', sessionId: selected })
    await t.pushOwnerDm('om_open', 'Start')
    await vi.waitFor(() => expect(t.sessionDeliveries(selected)).toHaveLength(1))
    const externalId = t.h.seam.linkForSession(selected)!.externalId
    t.raisePrompt(selected, makeFreeTextQuestion('prompt_committed', 'Answer before unpair'))
    await vi.waitFor(() => expect(t.svc.router.promptCards.awaitingWords(externalId)).toBeDefined())
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const mutations = t.h.host.chat!.current()!.mutations
    const respond = mutations.respondToPrompt.bind(mutations)
    vi.spyOn(mutations, 'respondToPrompt').mockImplementationOnce(async (...args) => {
      const result = await respond(...args)
      entered.resolve()
      await release.promise
      return result
    })
    const answering = t.pushOwnerDm('om_answer', 'Blue')
    await entered.promise
    expect(t.promptResponses).toHaveLength(1)
    await t.svc.updateAppMetadata(APP_ID, { ownerOpenId: undefined })
    release.resolve()
    await answering
    await vi.waitFor(() =>
      expect(t.typedAnswerOutcomes.find((row) => row.messageId === 'om_answer')?.result).toBe(true)
    )
    expect(t.promptResponses).toHaveLength(1)
    expect(
      t.server.ops.some((op) => op.kind === 'patch' && op.content?.includes('Answered here'))
    ).toBe(false)
    expect(t.sessionDeliveries(selected)).toHaveLength(1)
  })
  it('does not turn a quoted revoked owner question into a new member request', async () => {
    const selected = testOrcaSessionId('00002016')
    const t = await setupTypedAnswerHarness(cleanups, selected)
    t.bot.members = [
      { id: OWNER_OPEN_ID, name: 'Owner as member', source: 'lark', workspaceId: APP_ID }
    ]
    await t.svc.ownerDmSettings(t.bot.id, APP_ID, { mode: 'session', sessionId: selected })
    await t.pushOwnerDm('om_open', 'Start')
    await vi.waitFor(() => expect(t.sessionDeliveries(selected)).toHaveLength(1))
    const externalId = t.h.seam.linkForSession(selected)!.externalId
    t.raisePrompt(selected, makeFreeTextQuestion('prompt_revoked', 'Do not answer after unpair'))
    await vi.waitFor(() => expect(t.svc.router.promptCards.awaitingWords(externalId)).toBeDefined())
    const card = t.server.ops.find(
      (op) => op.kind === 'send' && op.content?.includes('Do not answer after unpair')
    )!
    await t.svc.updateAppMetadata(APP_ID, { ownerOpenId: undefined })
    await t.pushOwnerDm('om_revoked_answer', 'Blue', {
      parent_id: card.messageId,
      root_id: card.messageId
    })
    await vi.waitFor(() =>
      expect(
        t.typedAnswerOutcomes.find((row) => row.messageId === 'om_revoked_answer')?.result
      ).toBe(true)
    )
    expect(t.promptResponses).toEqual([])
    expect(t.h.messages(testOrcaSessionId('00000001'))).toEqual([])
    expect(t.sessionDeliveries(selected)).toHaveLength(1)
    await t.pushOwnerDm('om_member_fresh', 'An ordinary member request')
    await vi.waitFor(() =>
      expect(t.sessionDeliveries(testOrcaSessionId('00000001'))).toHaveLength(1)
    )
    expect(t.sessionDeliveries(testOrcaSessionId('00000001'))[0]?.deliveryId).toBe(
      'om_member_fresh'
    )
    expect(t.promptResponses).toEqual([])
  })
})
