import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { formatOrcaSessionAddress } from '../../../shared/agent-session/identity/orca-session-address'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  asRuntime,
  attachChat,
  botLoc,
  HOME,
  makeBot,
  TASK_CHAT,
  testChatId
} from '../../bots/bot-finished-chat-close.test-fixture'
import type { TabPerson } from '../../bots/team-share/teammate-rules'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_NOW } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { appendUsageLimitedTurn } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { sessionTabPlaceCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import type { StructuredSessionTabPublicationInput } from '../../runtime/session-tabs/chat/structured-session-tab-publication'
import { pluginHostCallRevoked } from '../workers/host-api/plugin-host-call-scope'
import { closeChatForPlugin } from './plugin-chat-close'
import { openChatForPlugin } from './plugin-chat-open'

const MINE = folderWorkspaceKey('fw-mine')
const AGENTS_CHAT = testChatId(60)
const UNAVAILABLE = { code: 'action_failed', message: 'no chat this plugin can use has this id' }

describe('a plugin acting on chats', () => {
  let rig: QueuedMessageTestRig | undefined
  let db: OrchestrationDb | undefined
  let dir: string | undefined

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    db?.close()
    void (dir && rmSync(dir, { recursive: true, force: true }))
    rig = db = dir = undefined
  })

  async function setup() {
    dir = mkdtempSync(join(tmpdir(), 'orca-plugin-chat-'))
    const d = (db = new OrchestrationDb(join(dir, 'orchestration.db')))
    const r = (rig = await createQueuedMessageTestRig({
      sessionId: TASK_CHAT,
      location: botLoc(MINE),
      restartable: true,
      recoveryCapsule: true
    }))
    setStructuredAgentSessionHost(r.host)
    await eventually(() =>
      expect(r.host.collaboratorsForTests().sessions.get(TASK_CHAT)?.child?.phase).toBe('ready')
    )
    await r.host.setSessionTabVisibility(TASK_CHAT, true)
    expect(await attachChat(r.host, AGENTS_CHAT, 'thread-agent')).toMatchObject({ ok: true })
    await r.host.setSessionTabVisibility(AGENTS_CHAT, true)

    const state: {
      focused: string
      pinned: boolean
      active: boolean
      people: TabPerson[]
      shown: string[]
      /** Runs after admission, before the tab is recorded. */
      beforePublish: () => void
      /** Runs while the workspace is looked up. */
      whileFinding: () => Promise<void>
    } = {
      focused: MINE,
      pinned: false,
      active: true,
      people: ['owner'],
      shown: [],
      beforePublish: () => {},
      whileFinding: async () => {}
    }
    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      resolveActiveWorktreeContext: async () => ({ worktreeId: state.focused }),
      resolveLocalStructuredSessionSnapshotWorktreeId: (id: string) => id,
      mobileSessionTabsByWorktree: {
        get: () => ({
          tabs: [{ type: 'agent-session', sessionId: TASK_CHAT, isPinned: state.pinned }]
        })
      },
      requireStore: () => ({ getWorkspaceSession: () => ({ activeWorktreeId: state.focused }) }),
      prepareStructuredAgentSessionRevealWorkspace: async () => {
        await state.whileFinding()
        return { current: () => true, check: () => {}, release: () => {} }
      },
      publishStructuredAgentSessionTab: async (input: StructuredSessionTabPublicationInput) => {
        state.beforePublish()
        await rig!.host.setSessionTabVisibility(input.sessionId, true, undefined, {
          check: () => input.workspaceAuthority?.check()
        })
      },
      showChatWithoutRaisingWindow: (_workspaceId: string, id: string) => {
        state.shown.push(id)
        return true
      },
      bots: { list: () => [makeBot(HOME)] },
      chatTabPeople: () => state.people,
      chatTabPersonOf: () => 'owner' as const,
      closeChatTabs: async () => ({ hostList: true }),
      captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
      currentLocalStructuredSessionPresentation: () => null,
      retireStructuredAgentSessionTabFromSnapshot: () => true,
      removeCapturedStructuredSessionSavedTabs: () => {},
      getExistingOrchestrationDb: () => d,
      getOrchestrationDb: () => d,
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
    })
    const scope = {
      assertActive: () => {
        if (!state.active) {
          throw pluginHostCallRevoked()
        }
      }
    }
    return {
      r,
      d,
      state,
      open: (id: string) => openChatForPlugin(runtime, id, scope),
      close: (id: string) => closeChatForPlugin(runtime, id, scope),
      place: (id: string) => sessionTabPlaceCheck(readAgentSessionRecordStore()!)(id)
    }
  }

  it("gives one answer for unknown, agents' and teammates' chats, and leaves them alone", async () => {
    const { r, state, open, close, place } = await setup()
    for (const id of [testChatId(99), AGENTS_CHAT, 'term_0123456789']) {
      await expect(open(id)).rejects.toMatchObject(UNAVAILABLE)
      await expect(close(id)).rejects.toMatchObject(UNAVAILABLE)
    }
    state.people = ['owner', 'teammate:finish-bot:acct-mate']
    await expect(open(TASK_CHAT)).rejects.toMatchObject(UNAVAILABLE)
    await expect(close(TASK_CHAT)).rejects.toMatchObject(UNAVAILABLE)
    state.people = ['owner']
    state.focused = folderWorkspaceKey('fw-elsewhere')
    await expect(close(TASK_CHAT)).rejects.toMatchObject(UNAVAILABLE)

    expect(state.shown).toEqual([])
    expect([TASK_CHAT, AGENTS_CHAT].map(place)).toEqual(['tab', 'tab'])
    expect([TASK_CHAT, AGENTS_CHAT].map((id) => r.host.hasSession(id))).toEqual([true, true])
  })

  it('closes a chat only while it is idle, unpinned and owes nothing', async () => {
    const { r, d, state, close, place } = await setup()
    state.pinned = true
    await expect(close(TASK_CHAT)).rejects.toMatchObject({ code: 'conflict' })
    state.pinned = false

    d.db
      .prepare('INSERT INTO open_bot_requests (from_handle, message_id) VALUES (?, ?)')
      .run(formatOrcaSessionAddress(TASK_CHAT), 'msg-open')
    await expect(close(TASK_CHAT)).rejects.toMatchObject({ code: 'conflict' })
    d.db.prepare("DELETE FROM open_bot_requests WHERE message_id = 'msg-open'").run()

    const turn = await r.workingSend()
    await expect(close(TASK_CHAT)).rejects.toMatchObject({ code: 'conflict' })
    await r.settleAccepted(turn, 'done')

    state.active = false
    await expect(close(TASK_CHAT)).rejects.toMatchObject({ code: 'consent_required' })
    state.active = true
    expect(place(TASK_CHAT)).toBe('tab')
    expect(r.host.hasSession(TASK_CHAT)).toBe(true)

    await close(TASK_CHAT)
    expect(place(TASK_CHAT)).toBe('closed')
    expect(r.host.hasSession(TASK_CHAT)).toBe(false)
    await close(TASK_CHAT)
  })

  it('reopens a closed chat without starting its agent, unless approval ended meanwhile', async () => {
    const { r, state, open, close, place } = await setup()
    await close(TASK_CHAT)
    state.beforePublish = () => {
      state.active = false
    }
    await expect(open(TASK_CHAT)).rejects.toMatchObject({ code: 'consent_required' })
    expect(place(TASK_CHAT)).toBe('closed')
    expect(state.shown).toEqual([])

    state.active = true
    state.beforePublish = () => {}
    expect(await open(TASK_CHAT)).toBe(true)
    expect(place(TASK_CHAT)).toBe('tab')
    expect(state.shown).toEqual([TASK_CHAT])
    expect(r.host.hasSession(TASK_CHAT)).toBe(false)
  })

  it('will not reopen a chat that would start its agent again by itself', async () => {
    const { r, state, open, place } = await setup()
    await appendUsageLimitedTurn((await r.host.conversation(TASK_CHAT)).journal, {
      fence: 1,
      resetsAt: HOST_TEST_NOW + 60_000
    })
    await r.host.close(TASK_CHAT, 'evict')
    await r.host.setSessionTabVisibility(TASK_CHAT, false)
    expect(place(TASK_CHAT)).toBe('closed')

    await expect(open(TASK_CHAT)).rejects.toMatchObject({ code: 'conflict' })
    expect(place(TASK_CHAT)).toBe('closed')
    expect(state.shown).toEqual([])
  })

  it('will not reopen a chat whose waiting mail would start its agent', async () => {
    const { d, open, close, place } = await setup()
    await close(TASK_CHAT)
    d.insertMessage({
      from: formatOrcaSessionAddress(testChatId(99)),
      to: formatOrcaSessionAddress(TASK_CHAT),
      subject: 'done'
    })
    await expect(open(TASK_CHAT)).rejects.toMatchObject({ code: 'conflict' })
    expect(place(TASK_CHAT)).toBe('closed')
  })

  it('leaves a chat closed when its owner closes it while it is being opened', async () => {
    const { r, state, open, place } = await setup()
    state.whileFinding = () => r.host.setSessionTabVisibility(TASK_CHAT, false).then(() => {})
    await expect(open(TASK_CHAT)).rejects.toMatchObject({ code: 'conflict' })
    expect(place(TASK_CHAT)).toBe('closed')
    expect(state.shown).toEqual([])
  })
})
