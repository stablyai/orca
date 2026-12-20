import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionConversationView } from '../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { mailRoot } from '../../../../../bots/bot-group-mail-root'
import {
  narrowGroupMailBatch,
  reserveGroupMailTurn
} from '../../../../../bots/bot-group-peer-requests'
import { runtimeBotGroups } from '../../../../../bots/bot-group-runtime'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationSessionCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { RpcContext } from '../../../core'
import { ORCHESTRATION_REPLY_METHOD } from './reply-method'
import { ORCHESTRATION_SEND_METHODS } from './send-methods'
import { botChat, receiveBotHomeMail } from '../federation/sending-bot-turn.test-fixture'

const PROJECT_CHAT_ID = testOrcaSessionId('33333333-3333-4333-8333-333333333333')
const PROJECT_CHAT_ADDRESS = `orca_session_id:${PROJECT_CHAT_ID}`
const BOT_A_SESSION_ID = testOrcaSessionId('bot-group-member-11111111-1111-4111-8111-111111111111')
const BOT_B_SESSION_ID = testOrcaSessionId('bot-group-member-22222222-2222-4222-8222-222222222222')
const BOT_B_ADDRESS = `orca_session_id:${BOT_B_SESSION_ID}`

function callerFor(sessionId: string): OrchestrationSessionCaller {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the handlers read.
  return {
    address: `orca_session_id:${sessionId}`,
    terminalHandle: null,
    orcaSessionId: sessionId,
    sessionId,
    paneKey: null
  } as unknown as OrchestrationSessionCaller
}

describe('local outbound sends from bot group members', () => {
  let dir: string
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let botA: ReturnType<typeof botChat>
  let botB: ReturnType<typeof botChat>

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-local-reply-group-'))
    db = new OrchestrationDb(join(dir, 'local.db'))
    runtime = new OrcaRuntimeService(null)
    vi.spyOn(runtime, 'getTerminalHandleForPaneKey').mockReturnValue(null)
    vi.spyOn(runtime, 'getLiveTerminalPaneKey').mockReturnValue(null)
    vi.spyOn(runtime, 'getTerminalPaneKey').mockReturnValue(null)
    runtime.setOrchestrationDb(db)

    botA = botChat('Planner', BOT_A_SESSION_ID)
    botB = botChat('Builder', BOT_B_SESSION_ID)
    const projectChat = agentSessionConversationView({
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: PROJECT_CHAT_ID })),
      location: {
        ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: PROJECT_CHAT_ID }))
          .location,
        workspaceId: 'worktree:wt-project'
      }
    })
    receiveBotHomeMail(runtime, botB, { others: [botA.record, projectChat] })
    vi.spyOn(runtime.bots, 'list').mockReturnValue([botA.bot, botB.bot])

    const groups = runtimeBotGroups(runtime)
    groups.store.put({
      id: 'room-1',
      name: 'Release',
      hostId: 'local',
      revision: 1,
      folder: '/work/release',
      folderWorkspaceId: 'folder:release',
      createdAt: 0,
      members: [
        { botId: botA.bot.id, sessionId: BOT_A_SESSION_ID },
        { botId: botB.bot.id, sessionId: BOT_B_SESSION_ID }
      ],
      replyMode: { kind: 'all' }
    })
    groups.store.append({
      id: 'post-1',
      groupId: 'room-1',
      author: { kind: 'owner' },
      text: 'Ask the local project chat to check status',
      createdAt: 0,
      turns: [
        {
          operationId: 'op-room-1',
          botId: botB.bot.id,
          botName: botB.bot.name,
          avatar: null,
          agent: 'codex',
          sessionId: BOT_B_SESSION_ID
        }
      ]
    })
    vi.spyOn(groups, 'captureLiveOperation').mockResolvedValue('op-room-1')
  })

  afterEach(() => {
    setStructuredAgentSessionHost(null)
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it.each(['handoff', 'question'] as const)(
    'binds a local %s send before notification so the project chat reply delivers and wakes the member',
    async (type) => {
      const groups = runtimeBotGroups(runtime)
      let boundAtNotify: string | null = null
      vi.mocked(runtime.notifyMessageArrived).mockImplementation((handle) => {
        if (handle === PROJECT_CHAT_ADDRESS) {
          const [sent] = db.getUnreadMessages(PROJECT_CHAT_ADDRESS)
          boundAtNotify = sent ? groups.store.peerMailOperation(sent.id) : null
        }
      })

      const send = ORCHESTRATION_SEND_METHODS[0]!
      await send.handler(
        {
          from: BOT_B_ADDRESS,
          to: PROJECT_CHAT_ADDRESS,
          subject: 'Check build',
          body: 'Please verify the local project.',
          type
        },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the handler reads.
        { runtime, orchestrationCaller: callerFor(BOT_B_SESSION_ID) } as RpcContext
      )

      const [ask] = db.getUnreadMessages(PROJECT_CHAT_ADDRESS)
      expect(ask).toBeDefined()
      expect(boundAtNotify).toBe('op-room-1')
      expect(groups.store.peerMailOperation(ask!.id)).toBe('op-room-1')

      await ORCHESTRATION_REPLY_METHOD.handler(
        { id: ask!.id, body: 'Build is green.' },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the handler reads.
        { runtime, orchestrationCaller: callerFor(PROJECT_CHAT_ID) } as RpcContext
      )

      const [reply] = db.getUnreadMessages(BOT_B_ADDRESS)
      expect(reply).toBeDefined()
      expect(reply!.type).toBe('status')
      expect(reply!.reply_to).toBe(ask!.id)
      expect(narrowGroupMailBatch(groups, BOT_B_SESSION_ID, [reply!]).messages).toEqual([reply])
      const memberB = groups.store.memberOf(BOT_B_SESSION_ID)!.member
      expect(mailRoot(groups, 'room-1', memberB, reply!)?.rootRequestId).toBe('post-1')

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reservation reads only the notice's session, operation and mail ids.
      reserveGroupMailTurn(groups, {
        sessionId: BOT_B_SESSION_ID,
        operationId: `op-wake-${type}`,
        body: {
          from: {
            orchestration: { message: 'mail-notice', messages: [{ messageId: reply!.id }] }
          }
        }
      } as never)
      expect(groups.store.operationMessage(`op-wake-${type}`)).toMatchObject({
        rootRequestId: 'post-1',
        mailFollowUp: true
      })

      // Isolation: another member never receives Bot B's reply, and unbound direct mail stays held.
      expect(narrowGroupMailBatch(groups, BOT_A_SESSION_ID, [reply!])).toEqual({
        messages: [],
        ended: []
      })
      const unsolicited = db.insertMessage({
        from: PROJECT_CHAT_ADDRESS,
        to: BOT_B_ADDRESS,
        subject: 'Unsolicited',
        body: 'Should stay held',
        type: 'status'
      })
      expect(narrowGroupMailBatch(groups, BOT_B_SESSION_ID, [unsolicited])).toEqual({
        messages: [],
        ended: []
      })
    }
  )

  it('delivers a late local reply as a report after Stop', async () => {
    const groups = runtimeBotGroups(runtime)
    const send = ORCHESTRATION_SEND_METHODS[0]!
    await send.handler(
      {
        from: BOT_B_ADDRESS,
        to: PROJECT_CHAT_ADDRESS,
        subject: 'Long check',
        body: 'Let me know when done.',
        type: 'handoff'
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the handler reads.
      { runtime, orchestrationCaller: callerFor(BOT_B_SESSION_ID) } as RpcContext
    )
    const [ask] = db.getUnreadMessages(PROJECT_CHAT_ADDRESS)
    await ORCHESTRATION_REPLY_METHOD.handler(
      { id: ask!.id, body: 'Finished after stop.' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the handler reads.
      { runtime, orchestrationCaller: callerFor(PROJECT_CHAT_ID) } as RpcContext
    )
    const [reply] = db.getUnreadMessages(BOT_B_ADDRESS)
    const through = groups.store.message('post-1')!.sequence
    groups.store.put({
      ...groups.store.get('room-1'),
      members: groups.store
        .get('room-1')
        .members.map((entry) =>
          entry.sessionId === BOT_B_SESSION_ID
            ? { ...entry, stoppedThroughSequence: through }
            : entry
        )
    })
    const stoppedMember = groups.store.memberOf(BOT_B_SESSION_ID)!.member
    expect(narrowGroupMailBatch(groups, BOT_B_SESSION_ID, [reply!]).messages).toEqual([reply])
    expect(mailRoot(groups, 'room-1', stoppedMember, reply!)?.rootRequestId).toBe(
      `reports:${BOT_B_SESSION_ID}`
    )
  })

  it('binds local group fan-out sends before notification so replies pass group narrowing', async () => {
    const groups = runtimeBotGroups(runtime)
    const listResult = { terminals: [{ handle: PROJECT_CHAT_ADDRESS, worktreeId: 'wt-project' }] }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: group addressing reads only handle and worktreeId from each terminal.
    vi.spyOn(runtime, 'listTerminals').mockResolvedValue(listResult as never)
    let boundAtNotify: string | null = null
    vi.mocked(runtime.notifyMessageArrived).mockImplementation((handle) => {
      if (handle === PROJECT_CHAT_ADDRESS) {
        const [sent] = db.getUnreadMessages(PROJECT_CHAT_ADDRESS)
        boundAtNotify = sent ? groups.store.peerMailOperation(sent.id) : null
      }
    })

    const send = ORCHESTRATION_SEND_METHODS[0]!
    await send.handler(
      {
        from: BOT_B_ADDRESS,
        to: '@worktree:wt-project',
        subject: 'Check workspace',
        body: 'Anyone there?',
        type: 'question'
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the handler reads.
      { runtime, orchestrationCaller: callerFor(BOT_B_SESSION_ID) } as RpcContext
    )
    const [ask] = db.getUnreadMessages(PROJECT_CHAT_ADDRESS)
    expect(ask).toBeDefined()
    expect(boundAtNotify).toBe('op-room-1')

    await ORCHESTRATION_REPLY_METHOD.handler(
      { id: ask!.id, body: 'All clear.' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the handler reads.
      { runtime, orchestrationCaller: callerFor(PROJECT_CHAT_ID) } as RpcContext
    )
    const [reply] = db.getUnreadMessages(BOT_B_ADDRESS)
    expect(narrowGroupMailBatch(groups, BOT_B_SESSION_ID, [reply!]).messages).toEqual([reply])
  })
})
