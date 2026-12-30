import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { deferred } from '../../../../acp/process/testing/acp-scripted-agent.test-support'
import { makeTestBot } from '../../../../bots/core/bot.test-fixture'
import {
  HOST_TEST_LOCATION,
  hostTestAttachParams,
  hostTestOperationId
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { QUEUED_RIG_CALLER } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  usageLimitContinueMessageId,
  usageLimitContinueTag
} from '../../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { settleBotRequestFailure } from '../../../rpc/methods/orchestration/messaging/bot-request-outcome'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  parseFederatedLifecycle,
  parseRelayedMessage
} from '../../legacy-remote-home/federation-sync-message'
import {
  assertRefusalWording,
  BOT_FOLDER_ID,
  cleanupBackupRefusalRig,
  SESSIONS,
  startBackupRefusalRig,
  type AccountId
} from './chat-worker-backup-refusal.test-fixture'

const SENDER_BOT_SESSION = testOrcaSessionId('4a2b3c4d-4444-4444-8444-444444444444')

afterEach(async () => {
  vi.restoreAllMocks()
  await cleanupBackupRefusalRig()
})

async function startBotHandoffRig(options: {
  workerCount: 1 | 2
  accounts?: readonly AccountId[]
}) {
  const receiverBot = makeTestBot({
    id: 'bot-receiver',
    name: 'Receiver',
    agent: 'claude',
    folderWorkspaceId: BOT_FOLDER_ID,
    chatSessionId: SESSIONS[0]
  })
  const senderBot = makeTestBot({
    id: 'bot-sender',
    name: 'Sender',
    agent: 'claude',
    folderWorkspaceId: 'folder-backup-refusal-sender',
    chatSessionId: SENDER_BOT_SESSION
  })
  const makeRuntime = (d: OrchestrationDb) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only runtime parts read by settleBotRequestFailure.
    ({
      parts: {
        commands: { automations: { listRuns: () => [], show: () => null } },
        bots: {
          lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
          records: { list: () => [receiverBot, senderBot], setHome: async () => receiverBot }
        },
        orchestration: { getOrchestrationDb: () => d, getExistingOrchestrationDb: () => d },
        records: { getLiveTerminalPaneKey: () => null, getTerminalProcessIncarnation: () => null },
        chatHost: { ensureStructuredAgentSessionHost: async () => {} },
        chats: { hasPublishedStructuredAgentSessionTab: () => true },
        mail: { notifyMessageArrived: () => {} }
      }
    }) as never

  const ctx = await startBackupRefusalRig({
    workerCount: options.workerCount,
    accounts: options.accounts,
    botWorkspace: true,
    onRequestFailure: (f, d) => settleBotRequestFailure(makeRuntime(d), f)
  })
  const senderAttach = hostTestAttachParams(null, {
    provider: 'claude',
    agent: 'claude',
    location: {
      ...HOST_TEST_LOCATION,
      workspaceId: folderWorkspaceKey('folder-backup-refusal-sender')
    },
    providerHandle: { kind: 'claude', sessionId: `thread-${SENDER_BOT_SESSION}`, leafUuid: null },
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/homes/a' },
    envelope: {
      sessionId: SENDER_BOT_SESSION,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    }
  })
  expect(await ctx.host.attach(QUEUED_RIG_CALLER, senderAttach)).toMatchObject({ ok: true })
  await ctx.host.tabs.setSessionTabVisibility(SENDER_BOT_SESSION, true)

  const admitHandoff = async (workerIndex: number, id: string) => {
    const sessionId = ctx.workers[workerIndex]!.sessionId
    const admitted = ctx.d.botRequests.admitBotRequest({
      rootKey: `handoff-${id}`,
      fromBotId: senderBot.id,
      toBotId: receiverBot.id,
      purpose: 'handoff',
      depth: 1,
      record: JSON.stringify({
        purpose: 'handoff',
        fromBotId: senderBot.id,
        fromBotName: senderBot.name,
        toBotId: receiverBot.id,
        toBotName: receiverBot.name,
        askers: [{ kind: 'owner' }]
      }),
      message: {
        id,
        from: `orca_session_id:${SENDER_BOT_SESSION}`,
        to: `orca_session_id:${sessionId}`,
        subject: `Handle task ${id}`
      }
    })
    if (admitted.kind !== 'sent') {
      throw new Error(`Handoff ${id} was not admitted`)
    }
    const openerKey = agentJournalItemKey({ provider: 'orca', clientMessageId: `opener-${id}` })
    await ctx.rig.journal(sessionId).appendItem(
      { provider: 'orca', clientMessageId: `opener-${id}` },
      {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: `Handoff ${id}` }],
        from: {
          kind: 'agent',
          senders: [],
          orchestration: {
            message: 'mail-notice',
            mailbox: `orca_session_id:${sessionId}`,
            dispatchId: null,
            messages: [
              { messageId: id, runId: 'run_handoff', from: `orca_session_id:${SENDER_BOT_SESSION}` }
            ]
          }
        }
      },
      {
        fence: ctx.store.getRecord(sessionId)!.lease.runtimeFence,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    )
    return { messageId: id, openerKey }
  }
  const senderMail = () =>
    ctx.d.inbox.getUnreadMessages(`orca_session_id:${SENDER_BOT_SESSION}`).map((m) => ({
      id: m.id,
      subject: m.subject,
      body: m.body
    }))
  return { ...ctx, admitHandoff, senderMail }
}

describe('backup account refusal during automatic switch', () => {
  it.each([
    ['local', 'noSubscription', false],
    ['relay', 'noSubscription', true],
    ['local', 'notSignedIn', false],
    ['relay', 'notSignedIn', true]
  ] as const)(
    'moves first %s worker (%s) quietly to C and gives followers one continuing notice then continues on C',
    async (_, mode, paired) => {
      const ctx = await startBackupRefusalRig({ paired, workerCount: 3 })
      await ctx.moveAllToBackupB()
      await ctx.moveLeadToAccount(mode, 'c', 2)
      expect(ctx.unreadMailboxMessages()).toEqual([])
      expect(ctx.relayedFor(0)).toEqual([])

      await ctx.failBackupTurn(1, mode)
      await ctx.failBackupTurn(2, mode)
      await ctx.settleReports()
      if (!paired) {
        const msgs = ctx.unreadMailboxMessages()
        expect(msgs).toHaveLength(2)
        for (const msg of msgs) {
          expect(msg.subject).toBe('Worker hit its usage limit')
          assertRefusalWording(msg.body, true)
          expect(JSON.parse(msg.payload ?? 'null')).toMatchObject({
            failureKind: 'usageLimitReached',
            orcaContinues: true
          })
        }
      } else {
        for (const idx of [1, 2]) {
          ctx.expectSingleRefusalNotice(idx, true)
        }
      }

      await ctx.host.usageLimitContinue.tick()
      ctx.advance(20_000)
      await eventually(async () => {
        await ctx.host.usageLimitContinue.tick()
        expect(ctx.dispatchCountFor(ctx.workers[1]!.sessionId)).toBe(2)
        expect(ctx.dispatchCountFor(ctx.workers[2]!.sessionId)).toBe(2)
      })
      await ctx.settleReports()
      for (let i = 0; i < 3; i++) {
        expect(ctx.store.getRecord(ctx.workers[i]!.sessionId)?.launchedAccount?.accountId).toBe('c')
        ctx.expectOpen(i)
      }
      if (!paired) {
        expect(ctx.unreadMailboxMessages()).toHaveLength(2)
      }
    },
    15_000
  )

  it.each([
    ['local', false],
    ['relay', true]
  ] as const)(
    'Reviewer 1: C held two minutes then six minutes pass gives one notice, keeps task open, and sends continue (%s)',
    async (_, paired) => {
      const ctx = await startBackupRefusalRig({ paired, workerCount: 2 })
      await ctx.moveAllToBackupB()
      await ctx.moveLeadToAccount('noSubscription', 'c', 2)
      const holdUntil = ctx.now() + 2 * 60_000
      ctx.setTargetHold((accountId, _g, now) =>
        accountId === 'c' && now < holdUntil ? holdUntil : undefined
      )

      await ctx.failBackupTurn(1, 'noSubscription')
      await ctx.settleReports()
      expect(ctx.dispatchCountFor(ctx.workers[1]!.sessionId)).toBe(1)
      ctx.expectSingleRefusalNotice(1, true)

      await ctx.host.usageLimitContinue.tick()
      ctx.advance(60_000)
      await ctx.host.usageLimitContinue.tick()
      expect(ctx.dispatchCountFor(ctx.workers[1]!.sessionId)).toBe(1)

      ctx.advance(60_000)
      await ctx.host.usageLimitContinue.tick()
      ctx.advance(4 * 60_000)
      await eventually(async () => {
        await ctx.host.usageLimitContinue.tick()
        expect(ctx.dispatchCountFor(ctx.workers[1]!.sessionId)).toBe(2)
      })
      await ctx.settleReports()
      expect(ctx.store.getRecord(ctx.workers[1]!.sessionId)?.launchedAccount?.accountId).toBe('c')
      ctx.expectSingleRefusalNotice(1, true)
    },
    15_000
  )

  it('Reviewer 2: follower with readForSweep unreadable gets one notice immediately with no wait', async () => {
    const ctx = await startBackupRefusalRig({ workerCount: 2 })
    await ctx.moveAllToBackupB()
    await ctx.moveLeadToAccount('noSubscription', 'c', 2)
    const cold = (
      ctx.host.usageLimitContinue as unknown as {
        cold: { readForSweep: (id: string, c?: boolean) => Promise<unknown> }
      }
    ).cold
    const real = cold.readForSweep.bind(cold)
    vi.spyOn(cold, 'readForSweep').mockImplementation(async (id, c) =>
      id === ctx.workers[1]!.sessionId ? 'unreadable' : real(id, c)
    )
    await ctx.failBackupTurn(1, 'noSubscription')
    await ctx.settleReports()
    ctx.expectSingleRefusalNotice(1, true)
  }, 15_000)

  it('Reviewer 3: quit (stopDelivery) while send is pending sends one notice and never fails task', async () => {
    const ctx = await startBackupRefusalRig({ workerCount: 1 })
    await ctx.moveAllToBackupB()
    const sendReached = deferred<void>()
    const releaseSend = deferred<Awaited<ReturnType<typeof ctx.host.send>>>()
    const realSend = ctx.host.send.bind(ctx.host)
    vi.spyOn(ctx.host, 'send').mockImplementation((caller, params) => {
      if (params.envelope.sessionId === ctx.workers[0]!.sessionId) {
        sendReached.resolve(undefined)
        return releaseSend.promise
      }
      return realSend(caller, params)
    })
    await ctx.failBackupTurn(0, 'noSubscription')
    const tick = ctx.host.usageLimitContinue.tick()
    await sendReached.promise
    expect(ctx.selected()).toBe('c')

    ctx.host.stopDelivery()
    await ctx.settleReports()
    ctx.expectSingleRefusalNotice(0, true)

    releaseSend.resolve({ ok: true } as Awaited<ReturnType<typeof ctx.host.send>>)
    await tick
    await ctx.settleReports()
    ctx.expectSingleRefusalNotice(0, true)
  }, 15_000)

  it('next account back on A waiting gives one continuing notice and keeps task open', async () => {
    const ctx = await startBackupRefusalRig({ workerCount: 2, accounts: ['a', 'b'] })
    await ctx.moveAllToBackupB()
    ctx.setSelected('a')
    await ctx.failBackupTurn(1, 'noSubscription')
    await ctx.settleReports()
    ctx.expectSingleRefusalNotice(1, true)
  }, 15_000)

  it.each([
    ['local', false],
    ['relay', true]
  ] as const)(
    'second refusal after continuing notice adds no second notice (%s)',
    async (_, paired) => {
      const ctx = await startBackupRefusalRig({
        paired,
        workerCount: 2,
        accounts: ['a', 'b', 'c', 'd']
      })
      await ctx.moveAllToBackupB()
      await ctx.moveLeadToAccount('noSubscription', 'c', 2)
      await ctx.settleContinue(0)

      await ctx.failBackupTurn(1, 'noSubscription')
      await ctx.settleReports()
      ctx.expectSingleRefusalNotice(1, true)

      await ctx.host.usageLimitContinue.tick()
      ctx.advance(20_000)
      await eventually(async () => {
        await ctx.host.usageLimitContinue.tick()
        expect(ctx.dispatchCountFor(ctx.workers[1]!.sessionId)).toBe(2)
      })
      await ctx.settleContinue(1)
      expect(ctx.store.getRecord(ctx.workers[1]!.sessionId)?.launchedAccount?.accountId).toBe('c')

      await ctx.moveLeadToAccount('noSubscription', 'd', 3)
      await ctx.failBackupTurn(1, 'noSubscription')
      await ctx.settleReports()
      ctx.expectSingleRefusalNotice(1, true)
    },
    15_000
  )

  it.each([
    ['local', false],
    ['relay', true]
  ] as const)(
    'holds while searching and sends one not-scheduled report keeping task open when no account is left (%s)',
    async (_, paired) => {
      const switchEntered = deferred<void>()
      const releaseSwitch = deferred<void>()
      const ctx = await startBackupRefusalRig({
        paired,
        workerCount: 1,
        accounts: ['a', 'b'],
        holdOnwardSwitch: () => {
          switchEntered.resolve(undefined)
          return releaseSwitch.promise
        }
      })
      await ctx.moveAllToBackupB()
      await ctx.failBackupTurn(0, 'noSubscription')
      const tick = ctx.host.usageLimitContinue.tick()
      await switchEntered.promise
      await ctx.flushRead(0)
      expect(ctx.unreadMailboxMessages()).toEqual([])
      expect(ctx.relayedFor(0)).toEqual([])

      releaseSwitch.resolve(undefined)
      await tick
      await ctx.settleReports()
      expect(ctx.selected()).toBe('b')
      ctx.expectSingleRefusalNotice(0, false)
    },
    15_000
  )

  it('disposition returns pending for a refused backup turn when opted in with includeRefused', async () => {
    const ctx = await startBackupRefusalRig({ workerCount: 2 })
    await ctx.moveAllToBackupB()
    await ctx.moveLeadToAccount('noSubscription', 'c', 2)
    const refusedTurnId = await ctx.failBackupTurn(1, 'noSubscription')
    expect(
      await ctx.host.usageLimitContinue.disposition(ctx.workers[1]!.sessionId, refusedTurnId, {
        includeRefused: true
      })
    ).toBe('pending')
  }, 15_000)

  it.each(['notSignedIn', 'noSubscription'] as const)(
    'Reviewer 4: real admitted bot handoff stays open quietly when first bot moves off refusing account (%s)',
    async (mode) => {
      const ctx = await startBotHandoffRig({ workerCount: 1 })
      const handoff = await ctx.admitHandoff(0, `msg_handoff_first_${mode}`)
      await ctx.moveAllToBackupB(() => handoff.openerKey)
      await ctx.moveLeadToAccount(mode, 'c', 2)
      expect(ctx.d.botRequestOutcomes.getBotRequestOutcome(handoff.messageId)).toBeNull()
      expect(ctx.senderMail()).toEqual([])
    },
    15_000
  )

  it.each(['notSignedIn', 'noSubscription'] as const)(
    'Reviewer 4: real admitted bot handoff tells sender not to redo work while follower bot can still continue (%s)',
    async (mode) => {
      const ctx = await startBotHandoffRig({ workerCount: 2 })
      const h0 = await ctx.admitHandoff(0, `msg_handoff_lead_${mode}`)
      const h1 = await ctx.admitHandoff(1, `msg_handoff_follow_${mode}`)
      await ctx.moveAllToBackupB((i) => (i === 0 ? h0.openerKey : h1.openerKey))
      await ctx.moveLeadToAccount(mode, 'c', 2)
      await ctx.failBackupTurn(1, mode)
      await ctx.settleReports()
      const mail = ctx.senderMail()
      expect(mail).toHaveLength(1)
      expect(mail[0]!.body).toContain("so don't redo it.")
      expect(mail[0]!.body).not.toContain('do it yourself')
      expect(mail[0]!.body).not.toContain('has room again')
      expect(mail[0]!.body).not.toContain('out of usage')
    },
    15_000
  )

  it('[guard] Reviewer 4: real admitted bot handoff with no account left still tells sender to do it yourself', async () => {
    const ctx = await startBotHandoffRig({ workerCount: 1, accounts: ['a', 'b'] })
    const handoff = await ctx.admitHandoff(0, 'msg_handoff_no_account')
    await ctx.moveAllToBackupB(() => handoff.openerKey)
    await ctx.failBackupTurn(0, 'noSubscription')
    await ctx.host.usageLimitContinue.tick()
    await ctx.settleReports()
    const mail = ctx.senderMail()
    expect(mail).toHaveLength(1)
    expect(mail[0]!.body).toContain('do it yourself')
  }, 15_000)

  it('[guard] Reviewer 5: switching off with peer already on C sends no immediate continue, and both settings off sends nothing', async () => {
    const ctx = await startBackupRefusalRig({ workerCount: 2 })
    await ctx.moveAllToBackupB()
    await ctx.moveLeadToAccount('noSubscription', 'c', 2)
    ctx.setSettings({ switchingOn: false, after: Infinity, autoContinueOn: true })
    await ctx.failBackupTurn(1, 'noSubscription')
    await ctx.host.usageLimitContinue.tick()
    expect(ctx.dispatchCountFor(ctx.workers[1]!.sessionId)).toBe(1)

    ctx.setSettings({ switchingOn: false, after: Infinity, autoContinueOn: false })
    ctx.advance(60_000)
    await ctx.host.usageLimitContinue.tick()
    await ctx.settleReports()
    expect(ctx.dispatchCountFor(ctx.workers[1]!.sessionId)).toBe(1)
  }, 15_000)

  it('[guard] Reviewer 5: Antigravity prediction-denied cause is not treated as a usage-limit refusal', async () => {
    const ctx = await startBackupRefusalRig({ workerCount: 1 })
    const sessionId = ctx.workers[0]!.sessionId
    const fence = ctx.store.getRecord(sessionId)!.lease.runtimeFence
    await ctx.failBackupTurn(0, 'predictionDenied')
    await ctx.settleReports()
    const msgs = ctx.unreadMailboxMessages()
    expect(msgs).toHaveLength(1)
    expect(msgs[0]!.subject).not.toBe('Worker hit its usage limit')
    expect(msgs[0]!.body).not.toContain('reached its usage limit')
    expect(JSON.parse(msgs[0]!.payload ?? 'null')).toMatchObject({
      failureKind: 'providerRejected'
    })

    const agyRootId = 'legacy:antigravity:root-1'
    await ctx.rig.journal(sessionId).appendLifecycleBatch({
      settlementId: 'agy-root-denied',
      fence,
      mutations: [
        {
          kind: 'item',
          itemId: agyRootId,
          body: {
            kind: 'turn',
            turnId: 'agy-root-1',
            state: 'completed',
            outcome: 'failure',
            completedAt: ctx.now()
          },
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        },
        {
          kind: 'item',
          itemId: 'legacy:antigravity:root-1-status',
          body: {
            kind: 'status',
            ...agentSessionFailureWords(
              agentSessionFailureFact('providerRejected', { predictionPermissionDenied: true }),
              { surface: 'row' }
            )
          },
          turnScope: { kind: 'turn', turnItemId: agyRootId }
        }
      ]
    })
    const resetTs = ctx.now()
    const contId = usageLimitContinueMessageId(
      resetTs + 100,
      usageLimitContinueTag({ turnItemId: agyRootId, resetsAt: resetTs }),
      '0123456789abcdef'
    )
    await ctx.rig.journal(sessionId).appendSubmission({
      clientMessageId: contId,
      payloadFingerprint: 'agy-cont-fp',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'continue' }] },
      origin: 'host',
      fence,
      usageLimitContinuation: { turnItemId: agyRootId, resetsAt: resetTs, resetFromSwitch: true }
    })
    const followTurnId = await ctx.failBackupTurn(
      0,
      'notSignedIn',
      agentJournalSubmissionKey(contId)
    )
    const snapshot = await ctx.rig.journal(sessionId).reads.requestFailure('turn', followTurnId)
    expect('quotaStop' in snapshot ? snapshot.quotaStop : undefined).toBeUndefined()
  }, 15_000)

  it('[guard] Slack and connector disposition without opt-in still returns ended for a refused backup turn', async () => {
    const ctx = await startBackupRefusalRig({ workerCount: 2 })
    await ctx.moveAllToBackupB()
    await ctx.moveLeadToAccount('noSubscription', 'c', 2)
    const refusedTurnId = await ctx.failBackupTurn(1, 'noSubscription')
    expect(
      await ctx.host.usageLimitContinue.disposition(ctx.workers[1]!.sessionId, refusedTurnId)
    ).toBe('ended')
  }, 15_000)

  it.each([
    ['local', false],
    ['relay', true]
  ] as const)(
    '[guard] reports an unrelated providerResponseFailed immediately without waiting for a switch (%s)',
    async (_, paired) => {
      const ctx = await startBackupRefusalRig({ paired, workerCount: 1 })
      await ctx.moveAllToBackupB()
      const switchesBefore = ctx.switchCalls.length
      await ctx.failBackupTurn(0, 'unrelated')
      await ctx.settleReports()
      expect(ctx.switchCalls.length).toBe(switchesBefore)
      if (!paired) {
        const msgs = ctx.unreadMailboxMessages()
        expect(msgs).toHaveLength(1)
        expect(JSON.parse(msgs[0]!.payload ?? 'null')).toMatchObject({
          failureKind: 'providerResponseFailed',
          outcome: 'failed'
        })
        expect(ctx.d.dispatches.getDispatchContextById(ctx.workers[0]!.dispatchId)?.status).toBe(
          'failed'
        )
      } else {
        const relayed = ctx.relayedFor(0)
        expect(relayed).toHaveLength(1)
        const report = parseFederatedLifecycle(
          parseRelayedMessage(relayed[0]!.payload),
          relayed[0]!.message_id,
          ctx.workers[0]!.dispatchId,
          ctx.workers[0]!.taskId
        )
        expect(report).toMatchObject({ kind: 'worker_report', outcome: 'failed' })
      }
    },
    15_000
  )
})
