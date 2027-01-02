import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  botLoc,
  makeBot,
  TASK_CHAT
} from '../../../bots/chats/bot-finished-chat-close.test-fixture'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { readBotChatsNow } from './bots/chats/chat-list'

describe('bots.chats', () => {
  let rig: QueuedMessageTestRig | undefined
  let db: OrchestrationDb | undefined
  let tempDir: string | undefined

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    db?.close()
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true })
    }
    rig = db = tempDir = undefined
  })

  it('reports a backgrounded chat as having no open tab while it still takes mail', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-bot-chats-'))
    db = new OrchestrationDb(join(tempDir, 'orchestration.db'))
    rig = await createQueuedMessageTestRig({
      sessionId: TASK_CHAT,
      location: botLoc(),
      restartable: true,
      recoveryCapsule: true
    })
    setStructuredAgentSessionHost(rig.host)
    await rig.host.tabs.setSessionTabVisibility(TASK_CHAT, true)
    const runtime = {
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      parts: { orchestration: { getOrchestrationDb: () => db! } }
    }
    const readOpenTab = () =>
      readBotChatsNow(runtime, makeBot(), null, true).find((chat) => chat.id === TASK_CHAT)?.openTab

    expect(readOpenTab()).toBe(true)

    await rig.host.tabs.setSessionTabVisibility(TASK_CHAT, false, undefined, { background: true })

    const chat = readBotChatsNow(runtime, makeBot(), null, true).find(
      (candidate) => candidate.id === TASK_CHAT
    )
    expect(chat).toMatchObject({ openTab: false, closed: false })
  })
})
