import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { dispatchDelivery } from '../connector-cloud/connector-deliveries'
import type { ConversationEvent } from './external-conversation-events'
import { HOME_CHAT_ID } from './local-dm-own-chats.test-fixture'
import { ownerDmRegressionContext } from './owner-dm-regression.test-fixture'
import type { Delivery } from './external-conversation-types'
import {
  APP_A,
  APP_B,
  setupTwoAppLarkHarness,
  summarizeLarkDestinations
} from './owner-dm-session-ownership.test-fixture'

describe('exclusive existing-session request ownership', () => {
  const { cleanups } = ownerDmRegressionContext()

  it.each(['session', 'home'] as const)(
    'reserves %s through admission and link, keeping replies and reports on the first Lark app',
    async (mode) => {
      const selected = testOrcaSessionId('00004101')
      const { bot, h, server, svc, pushOwnerDm } = await setupTwoAppLarkHarness(cleanups, selected)
      const choice = mode === 'home' ? { mode } : { mode, sessionId: selected }
      await svc.ownerDmSettings(bot.id, APP_A.appId, choice)
      await svc.ownerDmSettings(bot.id, APP_B.appId, choice)
      const session = mode === 'home' ? HOME_CHAT_ID : selected
      const chat = h.host.chat!.current()!
      const send = chat.send.bind(chat)
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      vi.spyOn(chat, 'send').mockImplementationOnce(async (...args) => {
        entered.resolve()
        await release.promise
        return send(...args)
      })
      const first = pushOwnerDm(APP_A, 'om_owner_a_pending', 'first owner request')
      try {
        await entered.promise
        expect(h.seam.linkForSession(session)).toBeUndefined()
        await pushOwnerDm(APP_B, 'om_owner_b_pending', 'competing owner request')
        await vi.waitFor(() =>
          expect(
            server.ops.some((op) =>
              op.content?.includes('selection changed or its chat is unavailable')
            )
          ).toBe(true)
        )
        expect(h.messages(session)).toHaveLength(0)
        expect(h.seam.linkForSession(session)).toBeUndefined()
      } finally {
        release.resolve()
      }
      await first
      await vi.waitFor(() => expect(h.messages(session)).toHaveLength(1))
      expect(h.seam.linkForSession(session)?.externalId.startsWith(`${APP_A.appId}:`)).toBe(true)
      h.finishLatestInboundTurn(session, 'FIRST_REPLY_ONLY_A')
      await vi.waitFor(() =>
        expect(summarizeLarkDestinations(server.ops, 'FIRST_REPLY_ONLY_A').length).toBeGreaterThan(
          0
        )
      )
      await svc.bridge.drainReplies()
      expect(
        summarizeLarkDestinations(server.ops, 'FIRST_REPLY_ONLY_A').every(
          (dest) => dest.bucket === 'appA'
        )
      ).toBe(true)
      h.runWorkerReportTurn(session, 'WORKER_REPLY_ONLY_A')
      await vi.waitFor(() =>
        expect(summarizeLarkDestinations(server.ops, 'WORKER_REPLY_ONLY_A').length).toBeGreaterThan(
          0
        )
      )
      await svc.bridge.drainReplies()
      expect(
        summarizeLarkDestinations(server.ops, 'WORKER_REPLY_ONLY_A').every(
          (dest) => dest.bucket === 'appA'
        )
      ).toBe(true)
      await pushOwnerDm(APP_B, 'om_owner_b_serial', 'still cannot take the linked chat')
      await vi.waitFor(() =>
        expect(
          server.ops.filter((op) =>
            op.content?.includes('selection changed or its chat is unavailable')
          ).length
        ).toBeGreaterThanOrEqual(2)
      )
      const history = h.messages(session)
      expect(history).toHaveLength(2)
      const deliveryIds = history.flatMap((item) =>
        item.body.kind === 'message' && item.body.connectorDelivery
          ? [item.body.connectorDelivery.deliveryId]
          : []
      )
      expect(deliveryIds).toEqual(['om_owner_a_pending'])
      expect(deliveryIds).not.toContain('om_owner_b_pending')
      expect(deliveryIds).not.toContain('om_owner_b_serial')
      const other = history.filter(
        (item) => item.body.kind === 'message' && !item.body.connectorDelivery
      )
      expect(other).toHaveLength(1)
      expect(other[0]?.itemId).toBe(agentJournalSubmissionKey('report-mail-2'))
      const report = other[0]!.body
      if (report.kind !== 'message') {
        throw new Error('expected report message')
      }
      expect(report.from?.kind).toBe('agent')
      expect(report.from?.orchestration?.message).toBe('mail-notice')
      expect(
        report.blocks.some(
          (block) => block.type === 'text' && block.text.includes('WORKER_REPLY_ONLY_A')
        )
      ).toBe(true)
      expect(h.seam.linkForSession(session)?.externalId.startsWith(`${APP_A.appId}:`)).toBe(true)
    }
  )

  it('protects the same Home from the actual Slack bot-chat entry during and after Lark admission', async () => {
    const { bot, h, server, svc, pushOwnerDm } = await setupTwoAppLarkHarness(
      cleanups,
      testOrcaSessionId('00004102')
    )
    await svc.ownerDmSettings(bot.id, APP_A.appId, { mode: 'home' })
    const slackKey = { source: 'slack' as const, externalId: 'T_SYNTH:D_OWNER:1700000000.000100' }
    const slackEvents: ConversationEvent[] = []
    cleanups.push(
      h.seam.watch(h.host, (event) => {
        if (event.kind !== 'snapshot' && event.conversation.source === 'slack') {
          slackEvents.push(event)
        }
      })
    )
    const slack = (id: string) =>
      dispatchDelivery(
        h.seam,
        h.host,
        {
          runTrigger: async () => {
            throw new Error('unexpected trigger delivery')
          }
        },
        {
          kind: 'start',
          deliveryId: id,
          expiresAt: h.getNow() + 60_000,
          conversation: slackKey,
          agent: bot.agent,
          placeId: Buffer.from(JSON.stringify(['bot-chat', bot.id])).toString('base64url'),
          prompt: 'Slack owner request',
          asker: { userId: 'U_SYNTH', role: 'owner', text: 'Slack owner request' }
        },
        (expiration) => expiration - h.getNow(),
        [],
        'synthetic-cloud-account'
      )!
    const chat = h.host.chat!.current()!
    const send = chat.send.bind(chat)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    vi.spyOn(chat, 'send').mockImplementationOnce(async (...args) => {
      entered.resolve()
      await release.promise
      return send(...args)
    })
    const first = pushOwnerDm(APP_A, 'om_lark_home_pending', 'Lark Home request')
    try {
      await entered.promise
      const competing = slack('slack_home_pending')
      expect(competing).not.toBeNull()
      expect(await competing.done).toMatchObject({ outcome: 'refused' })
      expect(h.seam.linkForSession(HOME_CHAT_ID)).toBeUndefined()
    } finally {
      release.resolve()
    }
    await first
    await vi.waitFor(() => expect(h.messages(HOME_CHAT_ID)).toHaveLength(1))
    expect(await slack('slack_home_serial').done).toMatchObject({ outcome: 'refused' })
    h.finishLatestInboundTurn(HOME_CHAT_ID, 'HOME_FIRST_LARK_ONLY')
    await vi.waitFor(() =>
      expect(summarizeLarkDestinations(server.ops, 'HOME_FIRST_LARK_ONLY').length).toBeGreaterThan(
        0
      )
    )
    h.runWorkerReportTurn(HOME_CHAT_ID, 'HOME_WORKER_LARK_ONLY')
    await vi.waitFor(() =>
      expect(summarizeLarkDestinations(server.ops, 'HOME_WORKER_LARK_ONLY').length).toBeGreaterThan(
        0
      )
    )
    await svc.bridge.drainReplies()
    for (const text of ['HOME_FIRST_LARK_ONLY', 'HOME_WORKER_LARK_ONLY']) {
      expect(
        summarizeLarkDestinations(server.ops, text).every((dest) => dest.bucket === 'appA')
      ).toBe(true)
      expect(
        slackEvents.some(
          (event) => event.kind === 'turn-ended' && event.lastAssistantMessage?.includes(text)
        )
      ).toBe(false)
    }
    expect(h.seam.linkForSession(HOME_CHAT_ID)?.source).toBe('lark')
  })

  it('keeps Slack-first Home ownership when Lark races its actual bot-chat entry', async () => {
    const { bot, h, server, svc, pushOwnerDm } = await setupTwoAppLarkHarness(
      cleanups,
      testOrcaSessionId('00004105')
    )
    await svc.ownerDmSettings(bot.id, APP_A.appId, { mode: 'home' })
    const slackKey = { source: 'slack' as const, externalId: 'T_SYNTH:D_FIRST:1700000000.000101' }
    const events: ConversationEvent[] = []
    cleanups.push(
      h.seam.watch(h.host, (event) => {
        if (event.kind !== 'snapshot') {
          events.push(event)
        }
      })
    )
    const chat = h.host.chat!.current()!
    const send = chat.send.bind(chat)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    vi.spyOn(chat, 'send').mockImplementationOnce(async (...args) => {
      entered.resolve()
      await release.promise
      return send(...args)
    })
    expect(await h.replyJournal.readOwed('synthetic-cloud-account', null, 20)).toEqual([])
    const first = dispatchDelivery(
      h.seam,
      h.host,
      {
        runTrigger: async () => {
          throw new Error('unexpected trigger delivery')
        }
      },
      {
        kind: 'start',
        deliveryId: 'slack_first_pending',
        expiresAt: h.getNow() + 60_000,
        conversation: slackKey,
        agent: bot.agent,
        placeId: Buffer.from(JSON.stringify(['bot-chat', bot.id])).toString('base64url'),
        prompt: 'Slack first request',
        asker: { userId: 'U_SYNTH', role: 'owner', text: 'Slack first request' }
      },
      (expiration) => expiration - h.getNow(),
      [],
      'synthetic-cloud-account'
    )!
    try {
      await entered.promise
      expect(h.seam.linkForSession(HOME_CHAT_ID)).toBeUndefined()
      await pushOwnerDm(APP_A, 'om_lark_competing_slack', 'cannot take Slack Home')
      await vi.waitFor(() =>
        expect(
          server.ops.some((op) =>
            op.content?.includes('selection changed or its chat is unavailable')
          ),
          JSON.stringify({ events, ops: server.ops })
        ).toBe(true)
      )
      expect(h.messages(HOME_CHAT_ID)).toHaveLength(0)
    } finally {
      release.resolve()
    }
    expect(await first.done).toMatchObject({ outcome: 'accepted' })
    expect(h.seam.linkForSession(HOME_CHAT_ID)?.externalId).toBe(slackKey.externalId)
    h.finishLatestInboundTurn(HOME_CHAT_ID, 'SLACK_FIRST_REPLY_ONLY')
    await vi.waitFor(() =>
      expect(
        events.some(
          (event) =>
            event.kind === 'turn-ended' &&
            event.conversation.externalId === slackKey.externalId &&
            event.stateOnly === true
        ),
        JSON.stringify({ events, ops: server.ops })
      ).toBe(true)
    )
    await vi.waitFor(async () => {
      const rows = await h.replyJournal.readOwed('synthetic-cloud-account', null, 20)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        account: 'synthetic-cloud-account',
        deliveryId: 'slack_first_pending',
        conversation: slackKey,
        sessionId: HOME_CHAT_ID,
        fill: {
          outcome: 'answered',
          answerDeliveryId: 'slack_first_pending',
          turnItemId: 'turn-item-1',
          prose: 'SLACK_FIRST_REPLY_ONLY'
        }
      })
    })
    await pushOwnerDm(APP_A, 'om_lark_serial_slack', 'still cannot take Slack Home')
    await vi.waitFor(() =>
      expect(
        server.ops.filter((op) =>
          op.content?.includes('selection changed or its chat is unavailable')
        ).length
      ).toBe(2)
    )
    h.runWorkerReportTurn(HOME_CHAT_ID, 'SLACK_WORKER_NO_LARK')
    await svc.bridge.drainReplies()
    const rows = await h.replyJournal.readOwed('synthetic-cloud-account', null, 20)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.deliveryId).toBe('slack_first_pending')
    expect(rows.filter((row) => row.fill?.prose === 'SLACK_WORKER_NO_LARK')).toEqual([])
    expect(
      events.filter(
        (event) =>
          event.kind === 'turn-ended' &&
          event.conversation.externalId === slackKey.externalId &&
          event.stateOnly === true
      )
    ).toHaveLength(1)
    expect(summarizeLarkDestinations(server.ops, 'SLACK_FIRST_REPLY_ONLY')).toEqual([])
    expect(summarizeLarkDestinations(server.ops, 'SLACK_WORKER_NO_LARK')).toEqual([])
    expect(h.seam.linkForSession(HOME_CHAT_ID)?.externalId).toBe(slackKey.externalId)
  })

  it('releases a determined pre-admission failure so the rejected origin can retry normally', async () => {
    const selected = testOrcaSessionId('00004103')
    const { bot, h, server, svc, pushOwnerDm } = await setupTwoAppLarkHarness(cleanups, selected)
    for (const app of [APP_A, APP_B]) {
      await svc.ownerDmSettings(bot.id, app.appId, { mode: 'session', sessionId: selected })
    }
    const observed: { id: string; result: Delivery }[] = []
    const deliver = h.seam.sendToExistingChat.bind(h.seam)
    vi.spyOn(h.seam, 'sendToExistingChat').mockImplementation(async (...args) => {
      const result = await deliver(...args)
      observed.push({ id: args[2], result })
      return result
    })
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    vi.spyOn(h.host.chat!.current()!, 'send').mockImplementationOnce(async () => {
      entered.resolve()
      await release.promise
      throw new Error('synthetic refusal before admission')
    })
    const first = pushOwnerDm(APP_A, 'om_failure_a', 'cannot be admitted')
    try {
      await entered.promise
      await pushOwnerDm(APP_B, 'om_failure_b_first', 'blocked while A is preparing')
      await vi.waitFor(() =>
        expect(
          observed.some(
            (entry) => entry.id === 'om_failure_b_first' && entry.result.outcome === 'refused'
          )
        ).toBe(true)
      )
      expect(h.messages(selected)).toHaveLength(0)
    } finally {
      release.resolve()
    }
    await first
    await vi.waitFor(() =>
      expect(
        observed.some((entry) => entry.id === 'om_failure_a' && entry.result.outcome === 'refused')
      ).toBe(true)
    )
    expect(h.seam.linkForSession(selected)).toBeUndefined()
    await pushOwnerDm(APP_B, 'om_failure_b_retry', 'a valid resend after release')
    await vi.waitFor(() => expect(h.messages(selected)).toHaveLength(1))
    expect(h.seam.linkForSession(selected)?.externalId.startsWith(`${APP_B.appId}:`)).toBe(true)
    h.finishLatestInboundTurn(selected, 'RETRY_REPLY_ONLY_B')
    await vi.waitFor(() =>
      expect(summarizeLarkDestinations(server.ops, 'RETRY_REPLY_ONLY_B').length).toBeGreaterThan(0)
    )
    h.runWorkerReportTurn(selected, 'RETRY_WORKER_ONLY_B')
    await vi.waitFor(() =>
      expect(summarizeLarkDestinations(server.ops, 'RETRY_WORKER_ONLY_B').length).toBeGreaterThan(0)
    )
    await svc.bridge.drainReplies()
    for (const text of ['RETRY_REPLY_ONLY_B', 'RETRY_WORKER_ONLY_B']) {
      expect(
        summarizeLarkDestinations(server.ops, text).every((dest) => dest.bucket === 'appB')
      ).toBe(true)
    }
  })

  it('keeps uncertain writes bound to their original recipient and does not replay them', async () => {
    const selected = testOrcaSessionId('00004104')
    const { bot, h, svc, pushOwnerDm } = await setupTwoAppLarkHarness(cleanups, selected)
    for (const app of [APP_A, APP_B]) {
      await svc.ownerDmSettings(bot.id, app.appId, { mode: 'session', sessionId: selected })
    }
    const seen: { args: Parameters<typeof h.seam.sendToExistingChat>; result: Delivery }[] = []
    const deliver = h.seam.sendToExistingChat.bind(h.seam)
    vi.spyOn(h.seam, 'sendToExistingChat').mockImplementation(async (...args) => {
      const result = await deliver(...args)
      seen.push({ args, result })
      return result
    })
    const send = vi
      .spyOn(h.host.chat!.current()!, 'send')
      .mockImplementationOnce(async (_caller, request) => {
        request.beforeRun?.()
        throw new Error('synthetic uncertain write after admission')
      })
    await pushOwnerDm(APP_A, 'om_uncertain_a', 'possibly committed')
    await vi.waitFor(() =>
      expect(
        seen.some(
          (entry) => entry.args[2] === 'om_uncertain_a' && entry.result.outcome === 'unknown'
        )
      ).toBe(true)
    )
    expect(h.seam.linkForSession(selected)?.externalId.startsWith(`${APP_A.appId}:`)).toBe(true)
    await pushOwnerDm(APP_B, 'om_uncertain_b', 'cannot steal uncertain work')
    await vi.waitFor(() =>
      expect(
        seen.some(
          (entry) => entry.args[2] === 'om_uncertain_b' && entry.result.outcome === 'refused'
        )
      ).toBe(true)
    )
    const original = seen.find((entry) => entry.args[2] === 'om_uncertain_a')!
    expect(await deliver(...original.args)).toMatchObject({ outcome: 'unknown' })
    expect(send).toHaveBeenCalledTimes(1)
    expect(h.seam.linkForSession(selected)?.externalId.startsWith(`${APP_A.appId}:`)).toBe(true)
  })
})
