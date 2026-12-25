import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { CONNECTOR_CLOUD_DISCORD_LEAVE_THREAD_FEATURE } from '../../shared/connector-cloud-features'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { leaveThreadRefusal } from '../bots/connectors/bot-leave-thread-authority'
import {
  askedInThread,
  leaveEligibleBatch
} from '../external-conversations/external-conversation-leave-eligibility'
import {
  installedLeaveLines,
  installLeaveLines,
  leaveLines,
  THREAD_LEFT_LINE
} from '../external-conversations/external-conversation-leave-lines'
import { leaveLineReplyId } from '../external-conversations/external-conversation-leave-line-rows'
import { installExternalConversations } from '../external-conversations/external-conversations-install'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readThreadMute } from '../external-conversations/external-conversation-link-writes'
import { writeLink } from '../external-conversations/external-conversation-links'
import type { ConversationKey } from '../external-conversations/external-conversation-types'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { CONNECTOR_LEAVE_THREAD_METHOD } from '../runtime/rpc/methods/connector-leave-thread'

const journalState = vi.hoisted((): { items: unknown[] } => ({ items: [] }))
vi.mock('../bots/bot-session-tabs', () => ({
  botOfSession: (_bots: unknown, sessionId: string) =>
    sessionId === 'sess-bot1' ? { id: 'bot1', name: 'Scout' } : null
}))
vi.mock('../bots/bot-chat-session', () => ({
  requireStructuredHost: async () => ({
    journalReads: async () => ({
      operationWindow: async () => ({ snapshot: { items: journalState.items, submissions: [] } })
    })
  })
}))

const DISCORD_THREAD: ConversationKey = {
  source: 'discord',
  externalId: '111111111111111111:222222222222222222:333333333333333333:bot1'
}
const DISCORD_DM: ConversationKey = {
  source: 'discord',
  externalId: 'discord.com:444444444444444444:555555555555555555:bot1'
}
const IMESSAGE: ConversationKey = {
  source: 'imessage',
  externalId: 'imessage:local:+15550100'
}
const LARK_THREAD: ConversationKey = {
  source: 'lark',
  externalId: 'cli_app1:omt_thread_1'
}
const TELEGRAM_TOPIC: ConversationKey = {
  source: 'telegram',
  externalId: 'telegram:800101:-100777:topic:42'
}

describe('multi-connector leave-thread RPC, authority, and leave-line delivery', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-leave-multi-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  async function setup(key: ConversationKey, cloudFeatures: string[] = []) {
    const store = createStore()
    const group = store.createProjectGroup({
      name: 'Bots',
      parentPath: testState.dir,
      connectionId: null,
      parentGroupId: null,
      createdFrom: 'manual'
    })
    const folder = store.createFolderWorkspace({
      projectGroupId: group.id,
      folderPath: testState.dir
    })
    writeLink(
      store,
      { worktreeId: folderWorkspaceKey(folder.id), sshHostId: null },
      {
        ...key,
        sessionId: 'sess-bot1',
        agent: 'claude',
        paneKey: 'pane-1',
        bot: { kind: 'bot', botId: 'bot1' },
        createdAt: 1
      }
    )
    await store.flushPendingOrThrowAsync()
    const leave = (turnId = 5000) =>
      CONNECTOR_LEAVE_THREAD_METHOD.handler(
        { sessionId: 'sess-bot1' },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime with only leave-thread deps.
        {
          runtime: {
            bots: { enabled: () => true },
            lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
            requireStore: () => store,
            getConnectorCloud: () => ({ cloudFeatures: () => new Set(cloudFeatures) }),
            getExternalConversationSeam: () => ({
              replyTarget: () => ({ key, turnId }),
              queued: async (_k: unknown, work: (signal: AbortSignal) => Promise<unknown>) => {
                await work(new AbortController().signal)
                return undefined
              }
            })
          },
          orchestrationCaller: { sessionId: 'sess-bot1' }
        } as unknown as Parameters<typeof CONNECTOR_LEAVE_THREAD_METHOD.handler>[1]
      )
    return { store, leave }
  }

  function setRunningTurn(opener: object) {
    journalState.items = [
      { itemId: 'u1', revision: 1, sequence: 1, observedAt: 1, body: opener },
      {
        itemId: 't1',
        revision: 1,
        sequence: 2,
        observedAt: 2,
        body: { kind: 'turn', turnId: 'p1', state: 'running', userItemId: 'u1' }
      }
    ]
  }

  it('gates Discord on the cloud feature, refuses Discord DMs and iMessage, and posts the Discord leave line via the shared reply payload', async () => {
    setRunningTurn({
      kind: 'message',
      role: 'user',
      text: 'leave this thread',
      origin: 'connector',
      connectorConversation: DISCORD_THREAD,
      asker: { role: 'member', place: { kind: 'channel', id: '333333333333333333' } },
      leaveEligible: true
    })

    // Without discord.leaveThread announced -> leave_unavailable.
    const gated = await setup(DISCORD_THREAD, ['sends.mentioned'])
    await expect(gated.leave()).rejects.toMatchObject({ code: 'leave_unavailable' })

    // With discord.leaveThread announced -> succeeds and leaveLines posts shared reply payload.
    const allowed = await setup(DISCORD_THREAD, [
      'sends.mentioned',
      CONNECTOR_CLOUD_DISCORD_LEAVE_THREAD_FEATURE
    ])
    expect(await allowed.leave(7001)).toEqual({ ok: true })
    expect(readThreadMute(allowed.store, DISCORD_THREAD)).toMatchObject({
      muted: true,
      leaveLine: 7001
    })

    const posted: unknown[] = []
    leaveLines({
      store: allowed.store,
      cloud: () => ({
        cloudFeatures: () => new Set([CONNECTOR_CLOUD_DISCORD_LEAVE_THREAD_FEATURE]),
        reply: async (body) => {
          posted.push(body)
          return { ok: true as const }
        }
      })
    }).resume(() => null)
    await vi.waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).toEqual({
      replyId: leaveLineReplyId(DISCORD_THREAD, 7001),
      conversation: DISCORD_THREAD,
      turnId: 7001,
      text: THREAD_LEFT_LINE,
      turnFor: 'none'
    })

    // Discord DM and iMessage refused with not_a_thread.
    const discordDm = await setup(DISCORD_DM, [CONNECTOR_CLOUD_DISCORD_LEAVE_THREAD_FEATURE])
    await expect(discordDm.leave()).rejects.toMatchObject({ code: 'not_a_thread' })
    const imsg = await setup(IMESSAGE, [CONNECTOR_CLOUD_DISCORD_LEAVE_THREAD_FEATURE])
    await expect(imsg.leave()).rejects.toMatchObject({ code: 'not_a_thread' })
  })

  it('enforces the same direct-sender and no-mixed-turn authority rules on Discord, Lark, and Telegram', () => {
    const discordAsker = { role: 'member', place: { kind: 'channel', id: '333333333333333333' } }
    const larkAsker = { role: 'member', place: { kind: 'channel', id: 'oc_group_1' } }
    const tgAsker = { role: 'owner', place: { kind: 'group_message', id: '-100777' } }

    expect(askedInThread(discordAsker, DISCORD_THREAD)).toBe(true)
    expect(askedInThread({ ...discordAsker, app: true }, DISCORD_THREAD)).toBe(false)
    expect(askedInThread({ ...discordAsker, via: { userId: 'u2' } }, DISCORD_THREAD)).toBe(false)
    expect(
      askedInThread({ role: 'member', place: { kind: 'channel', id: '999' } }, DISCORD_THREAD)
    ).toBe(false)

    expect(askedInThread(larkAsker, LARK_THREAD)).toBe(true)
    expect(askedInThread({ role: 'owner', place: { kind: 'im', id: 'oc_dm' } }, LARK_THREAD)).toBe(
      false
    )
    expect(
      askedInThread(larkAsker, { source: 'lark', externalId: 'cli_app1:open_id:ou_owner' })
    ).toBe(false)

    expect(askedInThread(tgAsker, TELEGRAM_TOPIC)).toBe(true)
    expect(
      askedInThread({ role: 'owner', place: { kind: 'dm', id: '5001' } }, TELEGRAM_TOPIC)
    ).toBe(false)
    expect(
      leaveEligibleBatch({ ...TELEGRAM_TOPIC, bot: { kind: 'bot', botId: 'bot1' } }, tgAsker, [
        { asker: { ...tgAsker, app: true } }
      ])
    ).toEqual({})

    // Worker report / agent mail turns cannot leave any connector's thread.
    const reportRow = (itemId: string, sequence: number, body: unknown) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journal row stub with only fields leaveThreadRefusal reads.
      ({ itemId, revision: 1, sequence, observedAt: sequence, body }) as AgentJournalRenderItem
    for (const conv of [DISCORD_THREAD, LARK_THREAD, TELEGRAM_TOPIC]) {
      const refusal = leaveThreadRefusal(
        [
          reportRow('u1', 1, {
            kind: 'message',
            role: 'user',
            text: 'worker report: leave this thread',
            from: { kind: 'worker', name: 'helper' }
          }),
          reportRow('t1', 2, { kind: 'turn', turnId: 'p1', state: 'running', userItemId: 'u1' })
        ],
        [],
        conv
      )
      expect(refusal).toBe('leave_refused_mixed')
    }
  })

  it('orders local leaveLines after answerPending clears on turnEndsTaken and resumes on restart', async () => {
    const { store } = await setup(LARK_THREAD)
    const link = { ...LARK_THREAD, sessionId: 'sess-bot1' }
    writeLink(
      store,
      {
        worktreeId: folderWorkspaceKey(store.getFolderWorkspaces()[0]!.id),
        sshHostId: null
      },
      {
        ...LARK_THREAD,
        sessionId: 'sess-bot1',
        agent: 'claude',
        paneKey: 'pane-1',
        bot: { kind: 'bot', botId: 'bot1' },
        muted: true,
        leaveLine: 9001,
        createdAt: 1
      }
    )
    await store.flushPendingOrThrowAsync()

    let answerPending = true
    let checkedPending = 0
    const sent: { turnId: number; text: string }[] = []
    const lines = leaveLines({
      store,
      cloud: () => null,
      answerPending: async () => {
        checkedPending += 1
        return answerPending
      },
      localReply: async (_l, turnId, text) => {
        sent.push({ turnId, text })
        return true
      },
      setTimer: () => {}
    })

    // While the turn's answer is still unsent in the outbox, the leave line waits.
    lines.afterTurnEnd(link, 9001, false)
    await vi.waitFor(() => expect(checkedPending).toBe(1))
    expect(sent).toEqual([])

    // Once the drainer acknowledges the answer and calls turnEndsTaken, the leave line posts once.
    answerPending = false
    lines.turnEndsTaken([{ kind: 'reply', conversation: LARK_THREAD, turnId: 9001 }])
    await vi.waitFor(() => expect(sent).toEqual([{ turnId: 9001, text: THREAD_LEFT_LINE }]))
    expect(readThreadMute(store, LARK_THREAD)).toEqual({ botId: 'bot1', muted: true })
  })

  it('keeps runtime this-binding on ensureStructuredAgentSessionHost when installing local leave lines', async () => {
    const { store } = await setup(LARK_THREAD)
    writeLink(
      store,
      {
        worktreeId: folderWorkspaceKey(store.getFolderWorkspaces()[0]!.id),
        sshHostId: null
      },
      {
        ...LARK_THREAD,
        sessionId: 'sess-bot1',
        agent: 'codex',
        paneKey: 'pane-1',
        bot: { kind: 'bot', botId: 'bot1' },
        muted: true,
        leaveLine: 9002,
        createdAt: 1
      }
    )
    await store.flushPendingOrThrowAsync()

    const enqueued: { prose: string; externalId: string }[] = []
    let drained = 0
    const prevHost = getStructuredAgentSessionHost()
    const prevLines = installedLeaveLines()
    class FakeRuntime {
      ensured = 0
      larkHost = {
        repliesFilled: () => {
          drained += 1
        }
      }
      getOrchestrationDb = () => {
        throw new Error('unused')
      }
      getExistingOrchestrationDb = () => null
      listAutomationRuns = () => []
      showAutomation = () => {
        throw new Error('unused')
      }
      onWorktreeLifecycle = () => () => {}
      agentTransitions = { latestRow: () => null, subscribe: () => () => {} }
      async ensureStructuredAgentSessionHost(): Promise<void> {
        // Fails with TypeError if detached from the runtime instance.
        this.ensured += 1
      }
    }
    const runtime = new FakeRuntime()
    const fakeJournal = {
      readOnly: false,
      read: async () => [],
      unsentAnswer: async () => false,
      enqueueFilled: async (row: { prose: string; conversation: { externalId: string } }) => {
        enqueued.push({ prose: row.prose, externalId: row.conversation.externalId })
        return true
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal session host stub for outbox test.
    setStructuredAgentSessionHost({
      deps: { store: { connectorReplies: () => fakeJournal } },
      subscribeTurnCompletions: () => () => {},
      subscribeStatus: () => () => {},
      usageLimitContinue: { onDispositionChange: () => () => {} }
    } as never)
    try {
      const installed = installExternalConversations(store, runtime)
      const seam = installed.current()!
      const lines = installedLeaveLines()!
      lines.afterTurnEnd({ ...LARK_THREAD, sessionId: 'sess-bot1' }, 9002, true)
      await vi.waitFor(() =>
        expect(enqueued).toEqual([{ prose: THREAD_LEFT_LINE, externalId: LARK_THREAD.externalId }])
      )
      expect(runtime.ensured).toBeGreaterThanOrEqual(2)
      expect(drained).toBe(1)
      expect(readThreadMute(store, LARK_THREAD)).toEqual({ botId: 'bot1', muted: true })
      seam.dispose('connectors_disabled')
    } finally {
      setStructuredAgentSessionHost(prevHost)
      installLeaveLines(prevLines)
    }
  })
})
