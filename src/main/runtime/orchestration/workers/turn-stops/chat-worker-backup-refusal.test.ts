import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionLaunchedAccount } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { deferred } from '../../../../acp/process/testing/acp-scripted-agent.test-support'
import { makeTestBot } from '../../../../bots/core/bot.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_NOW as NOW } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendFailedTurn,
  appendUsageLimitedTurn
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import {
  usageLimitContinueMessageId,
  usageLimitContinueTag
} from '../../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { openJournalDomainDatabase } from '../../../../native-chat/agent-session-journal/database/journal-domain-database'
import { journalDomainDatabasePath } from '../../../../native-chat/agent-session-journal/database/journal-host-database'
import { settleBotRequestFailure } from '../../../rpc/methods/orchestration/messaging/bot-request-outcome'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  parseFederatedLifecycle,
  parseRelayedMessage
} from '../../legacy-remote-home/federation-sync-message'
import {
  assertRefusalWording,
  cleanupBackupRefusalRig,
  SESSIONS,
  startBackupRefusalRig
} from './chat-worker-backup-refusal.test-fixture'

afterEach(async () => {
  vi.restoreAllMocks()
  await cleanupBackupRefusalRig()
})

describe('backup account refusal after usage limit', () => {
  it.each(['noSubscription', 'notSignedIn'] as const)(
    'lead refused (%s) with unreadable sweep gets one notice at once and keeps task open',
    async (mode) => {
      const ctx = await startBackupRefusalRig({ workerCount: 1 })
      await ctx.moveAllToBackupB()

      // Force readForSweep unreadable before lead refusal arrives: never waits, never hangs.
      const cold = (
        ctx.host.usageLimitContinue as unknown as {
          cold: { readForSweep: (id: string, c?: boolean) => Promise<unknown> }
        }
      ).cold
      vi.spyOn(cold, 'readForSweep').mockResolvedValue('unreadable')

      await ctx.failBackupTurn(0, mode)
      await ctx.settleReports()
      ctx.expectSingleRefusalNotice(0)
    },
    15_000
  )

  it.each([
    ['local', false],
    ['relay', true]
  ] as const)(
    'B then C refuse with no fourth account sends only one notice for the whole chain (%s)',
    async (_, paired) => {
      const ctx = await startBackupRefusalRig({
        paired,
        workerCount: 1,
        accounts: ['a', 'b', 'c']
      })
      await ctx.moveAllToBackupB()

      // B refuses -> immediate single notice, task open.
      await ctx.failBackupTurn(0, 'noSubscription')
      await ctx.settleReports()
      ctx.expectSingleRefusalNotice(0)

      // Host moves B -> C and continues worker onto C.
      await eventually(async () => {
        await ctx.host.usageLimitContinue.tick()
        expect(ctx.selected()).toBe('c')
        expect(ctx.dispatchCountFor(ctx.workers[0]!.sessionId)).toBe(2)
      })
      await ctx.settleContinue(0)
      expect(ctx.store.getRecord(ctx.workers[0]!.sessionId)?.launchedAccount?.accountId).toBe('c')

      // C also refuses with no fourth account left -> still only the one notice, task open.
      await ctx.failBackupTurn(0, 'noSubscription')
      await ctx.host.usageLimitContinue.tick()
      await ctx.settleReports()
      ctx.expectSingleRefusalNotice(0)
    },
    15_000
  )

  it.each([
    ['local', false],
    ['relay', true]
  ] as const)(
    'refusal after an already-reported original limited turn adds no second notice (%s)',
    async (_, paired) => {
      const ctx = await startBackupRefusalRig({
        paired,
        workerCount: 1,
        accounts: ['a', 'b'],
        switchingOn: false
      })
      const worker = ctx.workers[0]!
      const resetsAt = NOW + 60 * 60_000
      await appendUsageLimitedTurn(ctx.rig.journal(worker.sessionId), {
        fence: ctx.store.getRecord(worker.sessionId)!.lease.runtimeFence,
        resetsAt,
        name: `limit-a-${worker.dispatchId}`,
        at: ctx.now()
      })
      await ctx.publish(worker.sessionId)
      await ctx.settleReports()
      if (!paired) {
        expect(ctx.unreadMailboxMessages()).toHaveLength(1)
      } else {
        expect(ctx.relayedMessages(0)).toHaveLength(1)
      }

      // Account switches to B, worker continues on B, and B refuses -> original limit already notified.
      ctx.setSelected('b')
      await ctx.host.usageLimitContinue.tick()
      ctx.advance(20_000)
      await eventually(async () => {
        await ctx.host.usageLimitContinue.tick()
        expect(ctx.dispatchCountFor(worker.sessionId)).toBe(1)
      })
      await ctx.settleContinue(0)
      expect(ctx.store.getRecord(worker.sessionId)?.launchedAccount?.accountId).toBe('b')

      await ctx.failBackupTurn(0, 'noSubscription')
      await ctx.settleReports()
      if (!paired) {
        expect(ctx.unreadMailboxMessages()).toHaveLength(1)
      } else {
        expect(ctx.relayedMessages(0)).toHaveLength(1)
      }
      ctx.expectOpen(0)
    },
    15_000
  )

  it('one account only: own timed retry signed out keeps main behaviour without backup-refusal notice', async () => {
    const ctx = await startBackupRefusalRig({
      workerCount: 1,
      accounts: ['a'],
      switchingOn: false,
      autoContinueOn: true
    })
    const worker = ctx.workers[0]!
    const resetsAt = ctx.now() + 60_000
    await appendUsageLimitedTurn(ctx.rig.journal(worker.sessionId), {
      fence: ctx.store.getRecord(worker.sessionId)!.lease.runtimeFence,
      resetsAt,
      name: 'limit-a-only',
      at: ctx.now()
    })
    await ctx.publish(worker.sessionId)
    await ctx.settleReports()
    expect(ctx.unreadMailboxMessages()).toHaveLength(1)

    // Advance past reset so A runs its own timed retry, then A fails notSignedIn.
    ctx.advance(90_000)
    await eventually(async () => {
      await ctx.host.usageLimitContinue.tick()
      expect(ctx.dispatchCountFor(worker.sessionId)).toBe(1)
    })
    await ctx.settleContinue(0)
    expect(ctx.store.getRecord(worker.sessionId)?.launchedAccount?.accountId).toBe('a')

    await ctx.failBackupTurn(0, 'notSignedIn')
    await ctx.settleReports()

    const msgs = ctx.unreadMailboxMessages()
    expect(msgs).toHaveLength(2)
    expect(msgs[1]!.subject).toBe('Worker stopped on an error without reporting')
    expect(msgs[1]!.body).not.toContain('account it moved to refused it')
    expect(JSON.parse(msgs[1]!.payload ?? 'null')).toMatchObject({ failureKind: 'notSignedIn' })
  }, 15_000)

  it('quit (stopDelivery) during a pending send sends one notice and never fails task', async () => {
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
    await ctx.settleReports()
    ctx.expectSingleRefusalNotice(0)

    const tick = ctx.host.usageLimitContinue.tick()
    await sendReached.promise
    ctx.host.stopDelivery()

    releaseSend.resolve({ ok: true } as Awaited<ReturnType<typeof ctx.host.send>>)
    await tick
    await ctx.settleReports()
    ctx.expectSingleRefusalNotice(0)
  }, 15_000)

  it.each([
    ['local', 'noSubscription', false],
    ['relay', 'noSubscription', true],
    ['local', 'notSignedIn', false],
    ['relay', 'notSignedIn', true]
  ] as const)(
    'second %s worker (%s) refused after host already moved gets one notice at once, stays open, and continues on C',
    async (_, mode, paired) => {
      const ctx = await startBackupRefusalRig({ paired, workerCount: 2 })
      await ctx.moveAllToBackupB()

      // Lead moves host B -> C.
      await ctx.failBackupTurn(0, mode)
      await eventually(async () => {
        await ctx.host.usageLimitContinue.tick()
        expect(ctx.selected()).toBe('c')
        expect(ctx.dispatchCountFor(ctx.workers[0]!.sessionId)).toBe(2)
      })
      await ctx.settleReports()

      // Second worker refused on B after host already moved to C -> immediate notice, task open.
      await ctx.failBackupTurn(1, mode)
      await ctx.settleReports()
      if (!paired) {
        const msgs = ctx.unreadMailboxMessages()
        expect(msgs).toHaveLength(2)
        for (const msg of msgs) {
          expect(msg.subject).toBe('Worker hit its usage limit')
          assertRefusalWording(msg.body)
        }
      } else {
        ctx.expectSingleRefusalNotice(1)
      }

      // Follower continues on C via existing grace route.
      await ctx.host.usageLimitContinue.tick()
      ctx.advance(20_000)
      await eventually(async () => {
        await ctx.host.usageLimitContinue.tick()
        expect(ctx.dispatchCountFor(ctx.workers[1]!.sessionId)).toBe(2)
      })
      await ctx.settleReports()
      expect(ctx.store.getRecord(ctx.workers[1]!.sessionId)?.launchedAccount?.accountId).toBe('c')
      ctx.expectOpen(1)
    },
    15_000
  )

  it('[guard] ordinary quota stop keeps main behaviour (switch moves quietly; with switching off reports scheduled reset)', async () => {
    const ctx = await startBackupRefusalRig({
      workerCount: 1,
      accounts: ['a'],
      switchingOn: false
    })
    const worker = ctx.workers[0]!
    const resetsAt = NOW + 60 * 60_000
    await appendUsageLimitedTurn(ctx.rig.journal(worker.sessionId), {
      fence: ctx.store.getRecord(worker.sessionId)!.lease.runtimeFence,
      resetsAt,
      name: 'limit-ordinary',
      at: ctx.now()
    })
    await ctx.publish(worker.sessionId)
    await ctx.settleReports()

    const msgs = ctx.unreadMailboxMessages()
    expect(msgs).toHaveLength(1)
    expect(msgs[0]!.subject).toBe('Worker hit its usage limit')
    expect(msgs[0]!.body).toContain('The worker reached its usage limit.')
    expect(msgs[0]!.body).not.toContain('account it moved to refused it')
    expect(JSON.parse(msgs[0]!.payload ?? 'null')).toMatchObject({
      failureKind: 'usageLimitReached',
      orcaContinues: true
    })
  }, 15_000)

  it.each([
    ['local', false],
    ['relay', true]
  ] as const)(
    '[guard] unrelated providerResponseFailed fails task immediately without waiting for a switch (%s)',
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

  it('[guard] Antigravity prediction-denied cause is not treated as a usage-limit refusal', async () => {
    const ctx = await startBackupRefusalRig({ workerCount: 1 })
    const sessionId = ctx.workers[0]!.sessionId
    const fence = ctx.store.getRecord(sessionId)!.lease.runtimeFence
    await ctx.failBackupTurn(0, 'predictionDenied')
    await ctx.settleReports()
    const msgs = ctx.unreadMailboxMessages()
    expect(msgs).toHaveLength(1)
    expect(msgs[0]!.subject).not.toBe('Worker hit its usage limit')
    expect(msgs[0]!.body).not.toContain('reached its usage limit')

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

  it('[guard] ordinary bot quota callback matches main read counts (1 noticeAt, 0 readUsageLimitContinue, 0 disposition per call)', async () => {
    const botSession = SESSIONS[0]
    const folderId = 'folder-bot-quota-reads'
    const workspaceId = folderWorkspaceKey(folderId)
    const bot = makeTestBot({
      id: 'bot-quota',
      name: 'QuotaBot',
      agent: 'claude',
      folderWorkspaceId: folderId,
      chatSessionId: botSession
    })
    const localDb = new OrchestrationDb(':memory:')
    const readUsageLimitContinue = vi.fn(async () => ({ state: 'scheduled' as const }))
    const noticeAt = vi.fn(async () => NOW + 60_000)
    const awaitLimitSwitch = vi.fn(async () => null)
    const disposition = vi.fn(async () => 'pending' as const)
    const host = {
      deps: {
        store: {
          getConversation: (id: string) =>
            id === botSession ? { sessionId: id, location: { workspaceId } } : undefined,
          listConversations: () => [],
          getRecord: () => null,
          listRecords: () => []
        }
      },
      readUsageLimitContinue,
      usageLimitContinue: { noticeAt, awaitLimitSwitch, disposition },
      journalReads: async () => ({
        turnAttribution: async () => ({ messages: [] }),
        operationWindow: async () => ({ items: [], submissions: [] })
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only members read on this path.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only runtime parts read by settleBotRequestFailure.
    const runtime = {
      parts: {
        commands: { automations: { listRuns: () => [], show: () => null } },
        bots: {
          lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
          records: { list: () => [bot], setHome: async () => bot }
        },
        orchestration: { getOrchestrationDb: () => localDb },
        chatHost: { ensureStructuredAgentSessionHost: async () => {} },
        chats: { hasPublishedStructuredAgentSessionTab: () => true },
        mail: { notifyMessageArrived: () => {} }
      }
    } as never
    const failure: StructuredAgentSessionRequestFailure = {
      sessionId: botSession,
      agent: 'claude',
      kind: 'turn',
      id: 'turn-quota-1',
      outcome: 'failure',
      read: async () => ({
        sessionId: botSession,
        cursor: { epoch: 'e1', sequence: 2 },
        items: [
          {
            itemId: 'turn-quota-1',
            revision: 1,
            sequence: 1,
            observedAt: NOW,
            body: { kind: 'turn', turnId: 'turn-quota-1', state: 'completed', outcome: 'failure' }
          },
          {
            itemId: 'turn-quota-1:err',
            revision: 1,
            sequence: 2,
            observedAt: NOW,
            turnScope: { kind: 'turn', turnItemId: 'turn-quota-1' },
            body: {
              kind: 'status',
              ...agentSessionFailureWords(agentSessionFailureFact('usageLimitReached'), {
                surface: 'row'
              })
            }
          }
        ],
        submissions: []
      })
    }
    try {
      await settleBotRequestFailure(runtime, failure)
      expect(noticeAt).toHaveBeenCalledTimes(1)
      expect(readUsageLimitContinue).toHaveBeenCalledTimes(0)
      expect(disposition).toHaveBeenCalledTimes(0)

      for (let i = 0; i < 9; i++) {
        await settleBotRequestFailure(runtime, failure)
      }
      expect(noticeAt).toHaveBeenCalledTimes(10)
      expect(readUsageLimitContinue).toHaveBeenCalledTimes(0)
      expect(disposition).toHaveBeenCalledTimes(0)
    } finally {
      localDb.close()
    }
  })

  it.each([
    {
      label: 'legacy managed record without route matches managed retry with same accountId',
      from: {
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/homes/a' },
        accountId: 'a'
      },
      same: {
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/homes/a' },
        accountId: 'a',
        route: 'managed' as const
      },
      moved: {
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/homes/b' },
        accountId: 'b',
        route: 'managed' as const
      }
    },
    {
      label: 'managed retry whose home differs only by trailing slash is the same account',
      from: {
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/homes/a' },
        accountId: 'a',
        route: 'managed' as const
      },
      same: {
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/homes/a/' },
        accountId: 'a',
        route: 'managed' as const
      },
      moved: {
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/homes/b' },
        accountId: 'b',
        route: 'managed' as const
      }
    },
    {
      label: 'system login whose home differs only by trailing slash is the same account',
      from: {
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/homes/sys' },
        route: 'system' as const
      },
      same: {
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/homes/sys/' },
        route: 'system' as const
      },
      moved: {
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/homes/sys-other' },
        route: 'system' as const
      }
    }
  ])(
    'launch account identity: $label',
    async ({ from, same, moved }) => {
      const ctx = await startBackupRefusalRig({
        workerCount: 1,
        accounts: ['a', 'b'],
        switchingOn: false,
        autoContinueOn: false
      })
      const worker = ctx.workers[0]!
      const sessionId = worker.sessionId
      const fence = ctx.store.getRecord(sessionId)!.lease.runtimeFence
      const sql = openJournalDomainDatabase(journalDomainDatabasePath(ctx.rig.root)).db
      try {
        const pinLaunch = (
          itemId: string,
          account: Omit<AgentSessionLaunchedAccount, 'fence'> | null
        ) => {
          sql
            .prepare(
              'UPDATE journal_items SET launch_account_json = ? WHERE session_id = ? AND item_id = ?'
            )
            .run(account ? JSON.stringify({ fence, ...account }) : null, sessionId, itemId)
        }
        const resetsAt = ctx.now() + 60 * 60_000
        const rootName = 'limit-account-id'
        const rootId = agentJournalItemKey({ provider: 'orca', clientMessageId: rootName })
        await appendUsageLimitedTurn(ctx.rig.journal(sessionId), {
          fence,
          resetsAt,
          name: rootName,
          at: ctx.now()
        })
        pinLaunch(rootId, from)
        const appendRefusal = async (
          account: Omit<AgentSessionLaunchedAccount, 'fence'> | null,
          hex: string
        ) => {
          ctx.advance(100)
          const contId = usageLimitContinueMessageId(
            ctx.now(),
            usageLimitContinueTag({ turnItemId: rootId, resetsAt }),
            hex
          )
          await ctx.rig.journal(sessionId).appendSubmission({
            clientMessageId: contId,
            payloadFingerprint: `fp-${hex}`,
            body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'continue' }] },
            origin: 'host',
            fence,
            usageLimitContinuation: { turnItemId: rootId, resetsAt, resetFromSwitch: true }
          })
          const turnName = `refusal-id-${hex}`
          const turnId = agentJournalItemKey({ provider: 'orca', clientMessageId: turnName })
          await appendFailedTurn(
            ctx.rig.journal(sessionId),
            {
              fence,
              name: turnName,
              at: ctx.now(),
              userItemId: agentJournalSubmissionKey(contId)
            },
            agentSessionFailureFact('providerResponseFailed', {
              noSubscription: true,
              detail: { text: 'No active subscription', audience: 'person' }
            })
          )
          pinLaunch(turnId, account)
          await ctx.publish(sessionId)
          return turnId
        }

        // Same account in legacy/slash-variant form is NOT a move: keeps main's path (fails task).
        const sameTurnId = await appendRefusal(same, '0000000000000001')
        await ctx.settleReports()
        const sameSnap = await ctx.rig.journal(sessionId).reads.requestFailure('turn', sameTurnId)
        expect('quotaStop' in sameSnap ? sameSnap.quotaStop : undefined).toBeUndefined()
        expect(ctx.d.dispatches.getDispatchContextById(worker.dispatchId)?.status).toBe('failed')

        // Missing and unknown launch records also keep main's path.
        const unknownTurnId = await appendRefusal(
          { accountHome: moved.accountHome, route: 'unknown' },
          '0000000000000002'
        )
        const unknownSnap = await ctx.rig
          .journal(sessionId)
          .reads.requestFailure('turn', unknownTurnId)
        expect('quotaStop' in unknownSnap ? unknownSnap.quotaStop : undefined).toBeUndefined()

        const missingTurnId = await appendRefusal(null, '0000000000000003')
        const missingSnap = await ctx.rig
          .journal(sessionId)
          .reads.requestFailure('turn', missingTurnId)
        expect('quotaStop' in missingSnap ? missingSnap.quotaStop : undefined).toBeUndefined()

        // A real move to another account still classifies as a backup-account refusal.
        const movedTurnId = await appendRefusal(moved, '0000000000000004')
        const movedSnap = await ctx.rig.journal(sessionId).reads.requestFailure('turn', movedTurnId)
        expect('quotaStop' in movedSnap ? movedSnap.quotaStop : undefined).toEqual({
          retries: [rootId],
          refused: true
        })
      } finally {
        sql.close()
      }
    },
    15_000
  )

  it.each([
    ['local', false],
    ['relay', true]
  ] as const)(
    'long refusal chain (9 hops) sends one notice, while a second limit and intervening mail still notify (%s)',
    async (_, paired) => {
      const ctx = await startBackupRefusalRig({
        paired,
        workerCount: 1,
        accounts: ['a', 'b', 'c']
      })
      const worker = ctx.workers[0]!
      const sessionId = worker.sessionId
      const currentFence = () => ctx.store.getRecord(sessionId)!.lease.runtimeFence
      const sql = openJournalDomainDatabase(journalDomainDatabasePath(ctx.rig.root)).db
      try {
        const pinLaunch = (itemId: string, accountId: string) => {
          sql
            .prepare(
              'UPDATE journal_items SET launch_account_json = ? WHERE session_id = ? AND item_id = ?'
            )
            .run(
              JSON.stringify({
                fence: currentFence(),
                accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: `/homes/${accountId}` },
                accountId,
                route: 'managed'
              }),
              sessionId,
              itemId
            )
        }
        const noticeCount = () =>
          paired ? ctx.relayedMessages(0).length : ctx.unreadMailboxMessages().length
        const appendSwitchedRefusal = async (
          rootId: string,
          resetsAt: number,
          accountId: string,
          hex: string
        ) => {
          ctx.advance(100)
          const contId = usageLimitContinueMessageId(
            ctx.now(),
            usageLimitContinueTag({ turnItemId: rootId, resetsAt }),
            hex
          )
          await ctx.rig.journal(sessionId).appendSubmission({
            clientMessageId: contId,
            payloadFingerprint: `fp-${hex}`,
            body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'continue' }] },
            origin: 'host',
            fence: currentFence(),
            usageLimitContinuation: { turnItemId: rootId, resetsAt, resetFromSwitch: true }
          })
          await ctx.host.mutations.settleLateDispatch({
            sessionId,
            clientMessageId: contId,
            providerIdentity: {
              provider: 'claude',
              sessionId: `thread-${sessionId}`,
              uuid: `user-${contId}`
            }
          })
          const turnName = `chain-refusal-${hex}`
          const turnId = agentJournalItemKey({ provider: 'orca', clientMessageId: turnName })
          await appendFailedTurn(
            ctx.rig.journal(sessionId),
            {
              fence: currentFence(),
              name: turnName,
              at: ctx.now(),
              userItemId: agentJournalSubmissionKey(contId)
            },
            agentSessionFailureFact('notSignedIn')
          )
          pinLaunch(turnId, accountId)
          await ctx.publish(sessionId)
          await ctx.settleReports()
        }

        // Chain 1: A moves quietly to B, then 9 backup accounts refuse in a row (crossing hop 8).
        await ctx.moveAllToBackupB()
        ctx.setSettings({ switchingOn: false, autoContinueOn: false })
        const root1 = agentJournalItemKey({
          provider: 'orca',
          clientMessageId: `limit-a-${worker.dispatchId}`
        })
        const resetsAt1 = NOW + 60 * 60_000
        await ctx.failBackupTurn(0, 'notSignedIn')
        await ctx.settleReports()
        ctx.expectSingleRefusalNotice(0)

        for (let i = 2; i <= 9; i++) {
          await appendSwitchedRefusal(root1, resetsAt1, `b${i}`, `${i}`.padStart(16, '0'))
          expect(noticeCount()).toBe(1)
          ctx.expectOpen(0)
        }
        ctx.expectSingleRefusalNotice(0)

        // Chain 2: a second independent usage limit in the same chat gives a second notice.
        const resetsAt2 = NOW + 120 * 60_000
        const root2Name = 'limit-chain-2'
        const root2 = agentJournalItemKey({ provider: 'orca', clientMessageId: root2Name })
        ctx.setSettings({ switchingOn: true, autoContinueOn: true })
        await appendUsageLimitedTurn(ctx.rig.journal(sessionId), {
          fence: currentFence(),
          resetsAt: resetsAt2,
          name: root2Name,
          at: ctx.now()
        })
        pinLaunch(root2, 'b')
        await ctx.publish(sessionId)
        await eventually(async () => {
          await ctx.host.usageLimitContinue.tick()
          expect(ctx.selected()).toBe('c')
          expect(ctx.dispatchCountFor(sessionId)).toBe(2)
        })
        await ctx.settleContinue(0)
        await ctx.settleReports()
        expect(noticeCount()).toBe(1)

        ctx.setSettings({ switchingOn: false, autoContinueOn: false })
        await ctx.failBackupTurn(0, 'noSubscription')
        await ctx.settleReports()
        expect(noticeCount()).toBe(2)
        ctx.expectOpen(0)

        await appendSwitchedRefusal(root2, resetsAt2, 'b11', '00000000000000b1')
        expect(noticeCount()).toBe(2)
        ctx.expectOpen(0)

        // Intervening coordinator mail within chain 2 triggers a fresh refusal notice, then dedupes again.
        ctx.d.messages.insertMessage({
          from: 'coord',
          to: `dispatch:${worker.dispatchId}`,
          subject: 'Update',
          body: 'Keep going on another account',
          type: 'status'
        })
        await appendSwitchedRefusal(root2, resetsAt2, 'b12', '00000000000000b2')
        expect(noticeCount()).toBe(3)
        ctx.expectOpen(0)

        await appendSwitchedRefusal(root2, resetsAt2, 'b13', '00000000000000b3')
        expect(noticeCount()).toBe(3)
        ctx.expectOpen(0)
      } finally {
        sql.close()
      }
    },
    15_000
  )
})
