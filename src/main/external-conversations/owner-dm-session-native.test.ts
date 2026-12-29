import { describe, expect, it, vi } from 'vitest'
import { stopChat } from './external-conversation-chat'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { botConversations } from '../bots/chats/bot-conversations'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/dispatch-row-writer'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import type { LinkableChat } from './external-conversation-chat-delivery'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-links'
import { ExternalConversationSeam } from './external-conversation-seam'
import {
  FOLDER_ID,
  WORKTREE_ID,
  makeScoutBot,
  ownerDmRegressionContext
} from './owner-dm-regression.test-fixture'

describe('existing-session ownership at real native admission', () => {
  const { cleanups } = ownerDmRegressionContext()

  async function setup() {
    const sessionId = testOrcaSessionId('00004120')
    const bot = makeScoutBot()
    bot.chatSessionId = sessionId
    const rig = await createQueuedMessageTestRig({
      sessionId,
      agent: 'claude',
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: WORKTREE_ID,
        workspaceKind: 'folder'
      }
    })
    cleanups.push(() => rig.dispose())
    let folder: { id: string; externalConversations?: ExternalConversationLink[] } = {
      id: FOLDER_ID,
      externalConversations: []
    }
    const store: ExternalConversationLinkStore = {
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: () => {},
      getFolderWorkspaces: () => [folder],
      getFolderWorkspace: (id) => (id === FOLDER_ID ? folder : undefined),
      updateFolderWorkspace: (id, patch) => {
        if (id === FOLDER_ID) {
          folder = { ...folder, ...patch }
        }
      }
    }
    const db = new OrchestrationDb(':memory:')
    cleanups.push(() => db.close())
    const receipts = new DeliveryReceipts(() => db)
    const seam = new ExternalConversationSeam({
      store,
      receipts,
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: () => () => {}
    })
    cleanups.push(() => seam.dispose('connectors_disabled'))
    const bots = botConversations({
      bots: { enabled: () => true, list: () => [bot] },
      ensureChat: async () => sessionId,
      startSession: async () => sessionId,
      botWork: { pullRequests: async () => [] },
      launchOptions: () => ({})
    })
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let ensureCalls = 0
    const host: ExternalConversationHost = {
      bots,
      chat: {
        current: () => rig.host,
        ensure: async () => {
          if (++ensureCalls === 1) {
            entered.resolve()
            await release.promise
          }
          return rig.host
        },
        onChanged: () => () => {}
      }
    }
    const chat: LinkableChat = {
      worktreeId: rig.host.deps.store.getConversation(sessionId)!.location.workspaceId,
      sessionId,
      agent: 'claude',
      bot: { kind: 'bot', botId: bot.id }
    }
    return {
      sessionId,
      rig,
      seam,
      receipts,
      host,
      chat,
      entered,
      release,
      ensureCalls: () => ensureCalls
    }
  }

  it.each([false, true])(
    'does not admit a competing request before the first association; failure releases=%s',
    async (failFirst) => {
      const s = await setup()
      const a = { source: 'lark' as const, externalId: 'cli_a1b2c3d4e5f60001:owner-a' }
      const b = { source: 'lark' as const, externalId: 'cli_a1b2c3d4e5f60002:owner-b' }
      let permitted = true
      const first = s.seam.sendToExistingChat(s.host, a, 'native-a', s.chat, {
        text: 'native A',
        validate: () => permitted
      })
      try {
        await s.entered.promise
        expect(s.rig.host.publishedWork(s.sessionId)?.working).toBe(false)
        expect(s.seam.linkForSession(s.sessionId)).toBeUndefined()
        expect(
          await s.seam.sendToExistingChat(s.host, b, 'native-b', s.chat, {
            text: 'native B',
            validate: () => true
          })
        ).toMatchObject({ outcome: 'refused' })
        expect(s.ensureCalls()).toBe(1)
        expect(await s.rig.drafts(s.sessionId)).toHaveLength(0)
        if (failFirst) {
          permitted = false
        }
      } finally {
        s.release.resolve()
      }
      expect(await first).toMatchObject({ outcome: failFirst ? 'refused' : 'accepted' })
      if (failFirst) {
        expect(await s.receipts.recorded(a, 'native-a')).toBeNull()
        expect(await s.receipts.recorded(b, 'native-b')).toBeNull()
        expect(s.seam.linkForSession(s.sessionId)).toBeUndefined()
        expect(
          await s.seam.sendToExistingChat(s.host, b, 'native-b', s.chat, {
            text: 'native B',
            validate: () => true
          })
        ).toMatchObject({ outcome: 'accepted' })
      } else {
        expect(() =>
          s.seam.linkChat(b, { ...s.chat, bot: { kind: 'bot-chat', botId: s.chat.bot!.botId } })
        ).toThrow('external_conversation_session_owned')
        expect(s.seam.adoptRun(b, s.chat, 'cannot steal an admitted session')).toBe(false)
      }
      expect(s.seam.linkForSession(s.sessionId)?.externalId).toBe(
        failFirst ? b.externalId : a.externalId
      )
      const history = await s.rig.host.history({ sessionId: s.sessionId, direction: 'tail' })
      if (!history.ok) {
        throw new Error('native history unavailable')
      }
      expect(
        history.page.items.flatMap((item) =>
          item.body.kind === 'message' && item.body.role === 'user'
            ? item.body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
            : []
        )
      ).toEqual([failFirst ? 'native B' : 'native A'])
      expect(await s.rig.drafts(s.sessionId)).toHaveLength(0)
    }
  )
  it('rechecks Stop authority after currentWork before invoking the native mutation', async () => {
    const s = await setup()
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let allowed = true
    const currentWork = s.rig.host.currentWork.bind(s.rig.host)
    vi.spyOn(s.rig.host, 'currentWork').mockImplementationOnce(async (...args) => {
      const work = await currentWork(...args)
      if (!work) {
        throw new Error('native observed work unavailable')
      }
      vi.spyOn(work, 'working').mockReturnValue(true)
      entered.resolve()
      await release.promise
      return work
    })
    const cancel = vi.spyOn(s.rig.host.mutations, 'cancel')
    const result = stopChat(s.rig.host, { sessionId: s.sessionId }, undefined, () => allowed)
    await entered.promise
    allowed = false
    release.resolve()
    expect(await result).toMatchObject({ outcome: 'refused', reason: 'turn_not_running' })
    expect(cancel).not.toHaveBeenCalled()
  })
})
