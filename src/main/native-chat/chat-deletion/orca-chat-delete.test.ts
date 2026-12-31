import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '#shared/bot-types'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { setStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD
} from '../agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import * as sessionList from '../../ai-vault/listing/cached-session-list'
import * as botHome from '../../bots/workspaces/bot-home'
import { deleteAgentCopies } from './agent-chat-copies'
import { deleteOrcaChat, readBotChats } from './orca-chat-delete'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
})

const deletingRuntime = () =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleteOrcaChat reads only these runtime members; it finds no orchestration db.
  ({
    // Only the host's list holds the chat here.
    parts: {
      bots: { records: { list: () => [] } },
      events: { mobileNotifications: { reconcileStructuredQuestionAttention: () => {} } },
      orchestration: { getExistingOrchestrationDb: () => null },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} },
      chats: { chatTabPeople: () => [] },
      tabClose: { closeChatTabs: async () => ({ hostList: true }) }
    }
  }) as unknown as OrcaRuntimeService

const recordTurn = (state: 'running' | 'completed') =>
  rig!.providerEvents().appendItem(
    { provider: 'claude', sessionId: HOST_TEST_THREAD, uuid: 't1' },
    {
      kind: 'turn',
      turnId: 't1',
      state,
      ...(state === 'completed' ? { outcome: 'success' as const } : {})
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )

async function chatWithQueuedFollowUp(): Promise<QueuedMessageTestRig> {
  rig = await createQueuedMessageTestRig()
  const { host, drafts, workingSend, settleAccepted, send } = rig
  setStructuredAgentSessionHost(host)
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await settleAccepted(await workingSend(), 't1')
  recordTurn('running')
  await host.flushStreamedEvents(SESSION)
  await send('queued follow-up', 'queue-if-active').result
  await eventually(async () => expect(await drafts()).toHaveLength(1))
  return rig
}

it('deletes a chat without ever sending its queued follow-ups', async () => {
  const { host, store, dispatch } = await chatWithQueuedFollowUp()

  expect(await deleteOrcaChat(deletingRuntime(), SESSION)).toEqual({ outcome: 'deleted' })

  expect(store.getRecord(SESSION)).toBeNull()
  expect(host.hasSession(SESSION)).toBe(false)
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it.each(['the stop', 'the store'])(
  'keeps queued follow-ups paused when %s refuses the delete',
  async (refusedBy) => {
    const { host, store, drafts, queuePause, dispatch, closeSession } =
      await chatWithQueuedFollowUp()
    const queued = await drafts()
    if (refusedBy === 'the stop') {
      // The turn it waits behind ends as the stop fails, which would otherwise send it.
      closeSession.mockImplementationOnce(async () => {
        recordTurn('completed')
        await host.flushStreamedEvents(SESSION)
        return false
      })
    } else {
      vi.spyOn(store, 'forgetChat').mockResolvedValueOnce(false)
    }

    expect(await deleteOrcaChat(deletingRuntime(), SESSION)).toEqual({
      outcome: 'refused',
      reason: 'unavailable'
    })

    expect(await drafts()).toEqual(queued)
    expect(await queuePause()).not.toBeNull()
    expect(dispatch).toHaveBeenCalledTimes(1)
  }
)

it("counts only chats in the bot's own home as its chats, whatever its saved Home names", async () => {
  const sessionId = '5f0c1c1e-8f1a-4b7e-9d53-0a4f6f1f2b11'
  rig = await createQueuedMessageTestRig({
    sessionId,
    location: { ...HOST_TEST_LOCATION, workspaceKind: 'folder', workspaceId: 'folder:home-1' }
  })
  setStructuredAgentSessionHost(rig.host)
  const db = new OrchestrationDb(':memory:')
  try {
    const runtime = deletingRuntime()
    Object.assign(runtime.parts.orchestration, { getOrchestrationDb: () => db })
    const chatsOf = async (folderWorkspaceId: string) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readBotChats reads only the bot's home.
      const bot = { folderWorkspaceId, chatSessionId: sessionId } as Bot
      return (await readBotChats(runtime, bot)).chats.map(({ root }) => root)
    }
    expect(await chatsOf('home-1')).toEqual([sessionId])
    expect(await chatsOf('home-2')).toEqual([])
  } finally {
    db.close()
  }
})

it("deletes a chat's Claude file only when no other chat holds it and nobody wrote it since", async () => {
  rig = await createQueuedMessageTestRig({ agent: 'claude' })
  const { store } = rig
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-copies-')))
  const home = join(root, 'bots', 'scout')
  const file = join(root, 'claude', 'projects', 'scout', `${HOST_TEST_THREAD}.jsonl`)
  const own = join(root, 'claude', 'projects', 'scout', 'a-terminal-chat.jsonl')
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'claude'))
  vi.spyOn(botHome, 'botHomeFolder').mockReturnValue(home)
  vi.spyOn(botHome, 'botsRootFolder').mockReturnValue(join(root, 'bots'))
  const rows = [file, own].map((filePath) => ({
    agent: 'claude',
    filePath,
    sessionId: filePath === file ? HOST_TEST_THREAD : 'a-terminal-chat'
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these row fields are read.
  const listed = { sessions: rows, issues: [] } as unknown as Awaited<
    ReturnType<typeof sessionList.listAiVaultSessions>
  >
  vi.spyOn(sessionList, 'listAiVaultSessions').mockResolvedValue(listed)
  const runtime = deletingRuntime()
  Object.assign(runtime.parts, {
    host: { requireStore: () => ({ getWorkspaceSession: () => ({}) }) }
  })
  Object.assign(runtime.parts.chats, { mayRunInAnotherTerminal: async () => false })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only its folder is read, by the mocks.
  const bot = { folder: 'scout' } as Bot
  const view = store.getConversation(SESSION)!
  const heldBy = (others: string[]) =>
    Object.assign(Object.create(store) as typeof store, {
      conversationsKeyedBy: (...args: Parameters<typeof store.conversationsKeyedBy>) =>
        store
          .conversationsKeyedBy(...args)
          .flatMap((held) => [held, ...others.map((sessionId) => ({ ...view, sessionId }))])
    })
  const run = (others: string[], endedAt: number) =>
    deleteAgentCopies(runtime, heldBy(others), bot, new Map([[SESSION, endedAt]]), ['claude'])
  try {
    mkdirSync(join(file, '..'), { recursive: true })
    mkdirSync(home, { recursive: true })
    for (const path of [file, own]) {
      writeFileSync(path, `${JSON.stringify({ cwd: home })}\n`)
    }
    const later = Date.now() + 1000

    await run(['another-chat'], later)
    expect(existsSync(file)).toBe(true)

    expect(await run([], Date.now() - 60_000)).toEqual(['claude'])
    expect(existsSync(file)).toBe(true)

    expect(await run([], later)).toEqual([])
    expect(existsSync(file)).toBe(false)
    expect(existsSync(own)).toBe(true)
  } finally {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    rmSync(root, { recursive: true, force: true })
  }
})
