import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import { loadTeammateRigModules } from '../bots/team-share/teammate-rig-modules.test-support'
import {
  authorityProfile,
  openAuthorityRuntime,
  physicalReload,
  root
} from '../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { chatTabCommandsSettled } from '../runtime/terminal/layout/session-layout-apply.test-fixture'
import { submissionOf } from './connector-reply-matrix.test-fixture'
import { runtimeConversationHost } from './external-conversation-runtime-host'
import type { ConversationBots } from './external-conversation-bots'
import {
  chatPaneKey,
  type ConversationChat,
  type ConversationChatHost
} from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ExternalConversationHost } from './external-conversation-host'
import { findLink, type ExternalConversationLinkStore } from './external-conversation-links'
import { ExternalConversationSeam } from './external-conversation-seam'
import type { ConversationKey } from './external-conversation-types'
import { deliverLocalMessage } from './local-connector-admission'

const FOLDER_A = 'folder-bot-alpha'
const FOLDER_B = 'folder-bot-beta'
const WORKTREE_A = folderWorkspaceKey(FOLDER_A)
const WORKTREE_B = folderWorkspaceKey(FOLDER_B)
const BOT_A = 'bot-alpha'
const BOT_B = 'bot-beta'
const SESSION_A = 'session-alpha-1'
const CONNECTOR_KEY: ConversationKey = {
  source: 'lark',
  externalId: 'cli_test_app:oc_dm_user_1'
}

type FolderRecord = { id: string; externalConversations?: ExternalConversationLink[] }

function makeStore(initial: Record<string, ExternalConversationLink[]>) {
  const folders = new Map<string, FolderRecord>(
    Object.entries(initial).map(([id, externalConversations]) => [
      id,
      { id, externalConversations }
    ])
  )
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [...folders.values()],
    getFolderWorkspace: (id) => folders.get(id),
    updateFolderWorkspace: (id, patch) => {
      const current = folders.get(id)
      if (current) {
        folders.set(id, { ...current, ...patch })
      }
    }
  }
  return { store, folders }
}

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!()
  }
})

describe('botChatFor connector ownership across bots', () => {
  it('opens a new chat for Bot B instead of routing into Bot A when a connector moves', async () => {
    const linkForBotA: ExternalConversationLink = {
      ...CONNECTOR_KEY,
      sessionId: SESSION_A,
      agent: 'claude',
      paneKey: chatPaneKey(SESSION_A),
      bot: { kind: 'bot', botId: BOT_A },
      title: 'Private Bot A thread',
      seenAt: 1_700_000_001_000,
      muted: true,
      createdAt: 1_700_000_000_000
    }
    const { store, folders } = makeStore({
      [FOLDER_A]: [linkForBotA],
      [FOLDER_B]: []
    })
    const db = new OrchestrationDb(':memory:')
    const deliveredTo: { sessionId: string; text: string }[] = []
    let nextBetaSession = 0

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ConversationChat stub covering methods used by deliverToChat.
    const chat = {
      deps: {
        store: { getConversation: () => ({ currentFence: 1 }) }
      },
      send: async (
        _caller: unknown,
        req: {
          envelope: { sessionId: string; clientOperationId: string }
          body: AgentJournalMessageItem
        }
      ) => {
        const text = req.body.blocks
          .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
          .map((block) => block.text)
          .join('\n')
        deliveredTo.push({ sessionId: req.envelope.sessionId, text })
        return {
          ok: true as const,
          value: {
            sessionId: req.envelope.sessionId,
            submission: {
              clientMessageId: req.envelope.clientOperationId,
              payloadFingerprint: req.envelope.clientOperationId,
              fence: 1,
              dispatchState: 'accepted' as const,
              providerItemId: null,
              reason: null,
              submittedAt: 1_700_000_002_000,
              resolvedAt: 1_700_000_002_000
            }
          }
        }
      },
      conversation: async () => ({
        journal: { queuedMessages: { returned: async () => [] } }
      })
    } as unknown as ConversationChat

    const chatHost: ConversationChatHost = {
      current: () => chat,
      ensure: async () => chat,
      onChanged: () => () => {}
    }

    const open = vi.fn<ConversationBots['open']>(async (target) => {
      if (target.botId === BOT_B) {
        nextBetaSession += 1
        return {
          worktreeId: WORKTREE_B,
          sessionId: `session-beta-${nextBetaSession}`,
          agent: 'claude'
        }
      }
      return { worktreeId: WORKTREE_A, sessionId: SESSION_A, agent: 'claude' }
    })

    const bots: ConversationBots = {
      refusal: () => null,
      open,
      workLinks: async () => []
    }

    const seam = new ExternalConversationSeam({
      store,
      receipts: new DeliveryReceipts(() => db),
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      chatHost: () => chat
    })
    cleanups.push(() => {
      seam.dispose('connectors_disabled')
      db.close()
    })

    const host: ExternalConversationHost = { chat: chatHost, bots }

    const first = await deliverLocalMessage(seam, host, CONNECTOR_KEY, 'msg-beta-1', {
      agent: 'claude',
      target: { kind: 'bot', botId: BOT_B },
      prompt: 'Hello Bot B'
    })
    expect(first).toEqual({ outcome: 'accepted' })
    expect(deliveredTo).toEqual([{ sessionId: 'session-beta-1', text: 'Hello Bot B' }])
    expect(open).toHaveBeenCalledTimes(1)

    // Bot A's stale link is cleared and Bot B owns the link with fresh metadata.
    expect(folders.get(FOLDER_A)?.externalConversations).toEqual([])
    const linked = findLink(store, CONNECTOR_KEY)
    expect(linked?.workspace.worktreeId).toBe(WORKTREE_B)
    expect(linked?.link.sessionId).toBe('session-beta-1')
    expect(linked?.link.bot).toEqual({ kind: 'bot', botId: BOT_B })
    expect(linked?.link.title).not.toBe('Private Bot A thread')
    expect(linked?.link.muted).toBeUndefined()
    expect(linked?.link.seenAt).toBeNull()

    // A follow-up DM to Bot B reuses Bot B's chat rather than opening another chat.
    const second = await deliverLocalMessage(seam, host, CONNECTOR_KEY, 'msg-beta-2', {
      agent: 'claude',
      target: { kind: 'bot', botId: BOT_B },
      prompt: 'Follow-up for Bot B'
    })
    expect(second).toEqual({ outcome: 'accepted' })
    expect(open).toHaveBeenCalledTimes(1)
    expect(deliveredTo).toEqual([
      { sessionId: 'session-beta-1', text: 'Hello Bot B' },
      { sessionId: 'session-beta-1', text: 'Follow-up for Bot B' }
    ])
  })
})

it('keeps one Slack tab on concurrent deliveries and respects a later close on replay', async () => {
  await loadTeammateRigModules()
  vi.stubEnv('ORCA_USER_DATA_PATH', root)
  const rig = await openAuthorityRuntime(
    await authorityProfile(['ordinary-chat'], { visible: ['ordinary-chat'] })
  )
  const bot = makeTestBot({ folderWorkspaceId: rig.folderId })
  rig.profile.saveBot(bot)
  await rig.runtime.parts.chats.restoreStructuredAgentSessionTabs()
  const host = runtimeConversationHost(rig.runtime)
  const seam = rig.runtime.getExternalConversationSeam()!
  cleanups.push(() => seam.dispose('connectors_disabled'))
  let duringSend: (() => Promise<unknown>) | undefined
  vi.spyOn(rig.host, 'send').mockImplementation(async (_caller, request) => {
    await request.beforeRun?.()
    await duringSend?.()
    const clientMessageId = request.envelope.clientOperationId
    return {
      ok: true as const,
      replayed: false,
      cursor: { epoch: 'test', sequence: 1 },
      fence: 1,
      value: { clientMessageId, submission: submissionOf(clientMessageId) }
    }
  })
  const key: ConversationKey = { source: 'slack', externalId: 'T1:C1:1800000000.000001:UBOT' }
  const start = () =>
    seam.start(host, key, 'first', {
      target: { kind: 'bot', botId: bot.id },
      agent: 'codex',
      prompt: 'First'
    })
  const saved = async () => {
    await chatTabCommandsSettled()
    return rig.profile
      .getWorkspaceSession('local')
      .unifiedTabs?.[rig.workspace]?.map((t) => t.entityId)
  }

  await Promise.all([start(), start()])
  const sessionId = seam.linkedChat(key, bot.id)!.sessionId
  expect(await saved()).toEqual(['ordinary-chat', sessionId])
  const { tabs } = await rig.runtime.parts.tabs.listMobileSessionTabs(rig.workspace)
  const tab = tabs.find((t) => t.type === 'agent-session' && t.sessionId === sessionId)!
  const send = (id: string) => seam.send(host, key, id, { text: id })
  duringSend = () =>
    rig.runtime.parts.tabClose.closeMobileSessionTab(`id:${rig.workspace}`, tab.id, {
      reason: 'user',
      person: 'owner'
    })
  expect(await send('second')).toEqual({ outcome: 'accepted' })
  duringSend = undefined
  await Promise.all([start(), send('second')])
  expect(await saved()).toEqual(['ordinary-chat'])

  await Promise.all([send('third'), send('third'), send('fourth')])
  expect(await saved()).toEqual(['ordinary-chat', sessionId])
  const restored = await physicalReload(rig)
  expect(restored.store.isSessionTabVisible(sessionId)).toBe(true)
  expect(findLink(restored.profile, key)?.link).toMatchObject({
    sessionId,
    source: 'slack',
    seenAt: null
  })
})
