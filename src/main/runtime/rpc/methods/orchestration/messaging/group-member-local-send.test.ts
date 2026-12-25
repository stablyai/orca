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
import { narrowGroupMailBatch } from '../../../../../bots/bot-group-peer-requests'
import { runtimeBotGroups } from '../../../../../bots/bot-group-runtime'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { RpcContext } from '../../../core'
import { botChat, receiveBotHomeMail } from '../federation/sending-bot-turn.test-fixture'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { ORCHESTRATION_REPLY_METHOD } from './reply-method'

const PROJECT_CHAT_ID = '33333333-3333-4333-8333-333333333333'
const PROJECT_CHAT = `orca_session_id:${PROJECT_CHAT_ID}`

describe('a bot group member messaging a local project chat', () => {
  let dir: string
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-group-local-send-'))
    db = new OrchestrationDb(join(dir, 'orca.db'))
    runtime = new OrcaRuntimeService(null)
    vi.spyOn(runtime, 'getTerminalHandleForPaneKey').mockReturnValue(null)
    vi.spyOn(runtime, 'getLiveTerminalPaneKey').mockReturnValue(null)
    vi.spyOn(runtime, 'getTerminalPaneKey').mockReturnValue(null)
    runtime.setOrchestrationDb(db)
  })

  afterEach(() => {
    setStructuredAgentSessionHost(null)
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it.each(['handoff', 'question'] as const)(
    'wakes the member on the project chat reply to its %s',
    async (type) => {
      const groupSessionId = testOrcaSessionId(
        'bot-group-member-f76d45a0-bb2f-49e8-a2b1-6614ea1ae48c'
      )
      const groupAddress = `orca_session_id:${groupSessionId}`
      const member = botChat('Scout', groupSessionId)
      const saved = agentSessionRecordFixture(
        agentSessionLeaseFixture({ sessionId: PROJECT_CHAT_ID })
      )
      receiveBotHomeMail(runtime, member, { others: [agentSessionConversationView(saved)] })
      const groups = runtimeBotGroups(runtime)
      groups.store.put({
        id: 'room-1',
        name: 'Release',
        hostId: 'local',
        revision: 1,
        folder: '/work/release',
        folderWorkspaceId: 'folder:release',
        createdAt: 0,
        members: [{ botId: member.bot.id, sessionId: groupSessionId }],
        replyMode: { kind: 'all' }
      })
      groups.store.append({
        id: 'post-1',
        groupId: 'room-1',
        author: { kind: 'owner' },
        text: 'Ask the project chat to check the build',
        createdAt: 0,
        turns: [
          {
            operationId: 'op-room-1',
            botId: member.bot.id,
            botName: member.bot.name,
            avatar: null,
            agent: 'codex',
            sessionId: groupSessionId
          }
        ]
      })
      vi.spyOn(groups, 'captureLiveOperation').mockResolvedValue('op-room-1')
      const send = ORCHESTRATION_METHODS.find((method) => method.name === 'orchestration.send')!
      await send.handler(
        { from: groupAddress, to: PROJECT_CHAT, subject: 'Check the build', type },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
        {
          runtime,
          orchestrationCaller: {
            address: groupAddress,
            terminalHandle: null,
            orcaSessionId: groupSessionId,
            sessionId: groupSessionId,
            paneKey: null
          }
        } as unknown as RpcContext
      )
      const [request] = db.getUnreadMessages(PROJECT_CHAT)
      expect(request).toBeDefined()

      await ORCHESTRATION_REPLY_METHOD.handler(
        { id: request!.id, body: 'Build is green.' },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
        {
          runtime,
          orchestrationCaller: {
            address: PROJECT_CHAT,
            terminalHandle: null,
            orcaSessionId: PROJECT_CHAT_ID,
            sessionId: PROJECT_CHAT_ID,
            paneKey: null
          }
        } as unknown as RpcContext
      )
      const [reply] = db.getUnreadMessages(groupAddress)
      expect(reply?.body).toBe('Build is green.')
      expect(narrowGroupMailBatch(groups, groupSessionId, [reply!]).messages).toEqual([reply])
      const found = groups.store.memberOf(groupSessionId)!.member
      expect(mailRoot(groups, 'room-1', found, reply!)?.rootRequestId).toBe('post-1')
    }
  )
})
