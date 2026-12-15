import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  asRuntime,
  asStub,
  attachChat,
  botLoc,
  HOME,
  makeBot,
  TASK_CHAT,
  testChatId
} from '../../../bots/bot-finished-chat-close.test-fixture'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import type { RpcContext } from '../core'
import { BOT_CHATS_RENAME_METHOD } from './bots-chats-rename'

const OTHER_CHAT = testChatId(50)
let rig: QueuedMessageTestRig | undefined
let db: OrchestrationDb | undefined
let tmpDir: string | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
  void (tmpDir && rmSync(tmpDir, { recursive: true, force: true }))
  rig = db = tmpDir = undefined
})

async function setup(look: string[] = []) {
  tmpDir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-rename-'))
  const d = (db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
  const r = (rig = await createQueuedMessageTestRig({ sessionId: TASK_CHAT, location: botLoc() }))
  setStructuredAgentSessionHost(r.host)
  // The rig has no chat naming service; the record store is what it writes to.
  vi.spyOn(r.host, 'setUserConversationName').mockImplementation(async (id, name, write) => {
    const { record, applied, changed } = await r.store.setUserConversationName(id, name, write)
    return { name: record.conversationName ?? null, applied, changed }
  })
  expect(await attachChat(r.host, HOME, 'thread-home')).toMatchObject({ ok: true })
  const otherBot = {
    ...makeBot(OTHER_CHAT),
    id: 'bot-other',
    name: 'Other',
    folderWorkspaceId: 'fw-other'
  }
  const otherLoc = botLoc(folderWorkspaceKey(otherBot.folderWorkspaceId))
  expect(await attachChat(r.host, OTHER_CHAT, 'thread-other', otherLoc)).toMatchObject({ ok: true })
  const bots = [makeBot(HOME), otherBot]
  const runtime = asRuntime({
    ensureStructuredAgentSessionHost: async () => {},
    bots: { list: () => bots, assertEnabled: () => {} },
    getOrchestrationDb: () => d,
    lookAround: {
      botOfLook: (id: string) => (look.includes(id) ? bots[0].id : null),
      botOfTidyUp: () => null
    },
    answerLayoutWrite: (write: () => Promise<object>) => write()
  })
  const rename = (
    params: { chatId: string; title: string; bot?: string; callerSessionId?: string },
    agentSessionId?: string
  ) =>
    BOT_CHATS_RENAME_METHOD.handler(
      { callerSessionId: TASK_CHAT, ...params },
      asStub<RpcContext>({
        runtime,
        callerScope: { kind: 'host' },
        ...(agentSessionId ? { orchestrationCompatibilityEvidence: { agentSessionId } } : {})
      })
    )
  return { r, rename }
}

it("renames the calling bot's own chats, refusing another bot's and a look-around run's", async () => {
  const { r, rename } = await setup()
  expect(await rename({ chatId: `chat:${HOME}`, title: '  Release plan ' })).toMatchObject({
    bot: 'Finish Bot',
    chatId: HOME,
    title: 'Release plan',
    applied: true
  })
  expect(r.store.getRecord(HOME)?.conversationName).toBe('Release plan')
  await expect(rename({ chatId: OTHER_CHAT, title: 'Hijacked' })).rejects.toThrow(
    `Finish Bot has no chat ${OTHER_CHAT}`
  )
  expect(r.store.getRecord(OTHER_CHAT)?.conversationName ?? null).not.toBe('Hijacked')
})

it('refuses a rename from a look-around run, by its claim or by the session the dispatcher admitted', async () => {
  const { r, rename } = await setup([TASK_CHAT])
  await expect(rename({ chatId: HOME, title: 'Renamed' })).rejects.toThrow(LOOK_AROUND_REFUSAL)
  await expect(
    rename(
      { chatId: HOME, title: 'Renamed', bot: 'Finish Bot', callerSessionId: undefined },
      TASK_CHAT
    )
  ).rejects.toThrow(LOOK_AROUND_REFUSAL)
  expect(r.store.getRecord(HOME)?.conversationName ?? null).not.toBe('Renamed')
})
