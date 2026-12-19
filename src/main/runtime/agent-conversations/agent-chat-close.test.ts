import { expect, it, vi } from 'vitest'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  hostTestAttachParams,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { savedStructuredAgentSessionStatus } from '../../native-chat/agent-session-wire/observations/structured-agent-session-saved-status'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { makeStructuredAgentStatusSubject } from '../../../shared/agent-status/contracts/agent-status-subject'
import { makeTestBot } from '../../../shared/bots/bot.test-fixture'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'
import { botChatTakingMailNow } from '../rpc/methods/bots-chats'
import { botToolRelay } from '../../bots/tool-relay/bot-tool-relay'
import type { ClientSessionTabSelectionStore } from '../client/navigation/client-session-tab-selection'
import { closeFinishedAgentChats, closeFinishedBotChat } from './agent-chat-close'
import { chatPaneKey } from '../../../shared/agent-session/view/chat-pane-address'
import { MobileSessionSnapshotsByWorktree } from '../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { projectStructuredSessionTab } from '../session-tabs/chat/structured-session-tab-publication'

type Rig = Awaited<ReturnType<typeof createQueuedMessageTestRig>>
type Harness = ReturnType<ReturnType<typeof createOrchestrationRpcHarness>['setup']>
type SessionId = ReturnType<typeof testOrcaSessionId>
type Bot = ReturnType<typeof makeTestBot>

async function withSettledBotChat(
  run: (ctx: {
    rig: Rig
    runtime: Harness['runtime']
    ctx: Harness['ctx']
    bot: Bot
    sessionId: SessionId
  }) => Promise<void>,
  botOverrides?: Parameters<typeof makeTestBot>[0]
) {
  const sessionId = testOrcaSessionId('6970f8ab-6dc4-4715-99d1-39300c993f0f')
  const bot = makeTestBot(botOverrides)
  const location = {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
    workspaceKind: 'folder'
  } as const
  const subject = makeStructuredAgentStatusSubject(location, sessionId)
  const h = createOrchestrationRpcHarness()
  const { runtime, ctx } = h.setup(false)
  const rig = await createQueuedMessageTestRig({ sessionId, location })
  try {
    setStructuredAgentSessionHost(rig.host)
    vi.spyOn(runtime.bots, 'list').mockReturnValue([bot])
    vi.spyOn(runtime.lookAround, 'botOfLook').mockReturnValue(null)
    vi.spyOn(runtime.lookAround, 'botOfTidyUp').mockReturnValue(null)
    vi.spyOn(runtime, 'captureStructuredAgentSessionPresentation').mockReturnValue({
      raw: null,
      saved: []
    })
    vi.spyOn(runtime, 'currentLocalStructuredSessionPresentation').mockReturnValue(null)
    vi.spyOn(runtime, 'readChatCloseProtection').mockReturnValue(null)
    vi.spyOn(runtime, 'readChatCloseRevision').mockReturnValue('0:0:false')
    vi.spyOn(runtime, 'probeChatCloseDraft').mockResolvedValue('clean')
    await rig.host.close(sessionId, 'evict')
    await rig.host.setSessionTabVisibility(sessionId, true)
    await rig.store.updateRecord(sessionId, {
      kind: 'last-turn',
      lastTurn: { state: 'settled', at: 1_700_000_000_000, reply: 'Saved reply' }
    })
    agentHookServer.ingestStructuredStatus(
      savedStructuredAgentSessionStatus(rig.store.getConversation(sessionId)!),
      subject
    )

    await run({ rig, runtime, ctx, bot, sessionId })
  } finally {
    agentHookServer.dropStructuredStatus(subject)
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    h.cleanup()
    await rig.dispose()
  }
}

// The store is protected; the tests write a client selection through it as a paired client's navigation would.
const selectionsOf = (runtime: Harness['runtime']): ClientSessionTabSelectionStore =>
  runtime['clientSessionTabSelections']

const options = { olderThanMs: 60 * 60_000 }

type SavedTabExtra = { id?: string; lastFocusedAt?: number; isPinned?: boolean }

function stubSavedTab(
  runtime: Harness['runtime'],
  sessionId: string,
  worktreeId: string,
  extra: SavedTabExtra = {}
) {
  vi.spyOn(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the saved-session read is protected; the stub keeps its name and session shape.
    runtime as unknown as { getWorkspaceSessionForWorktree: () => unknown },
    'getWorkspaceSessionForWorktree'
  ).mockReturnValue({
    unifiedTabs: {
      [worktreeId]: [
        { id: 'tab-1', entityId: sessionId, contentType: 'agent-session', worktreeId, ...extra }
      ]
    }
  })
}

/** Runs `land` inside the writer's check: after its admission, before the hide commits. */
function landBeforeHideCommits(rig: Rig, land: () => void) {
  const hide = rig.host.setSessionTabVisibility.bind(rig.host)
  return vi
    .spyOn(rig.host, 'setSessionTabVisibility')
    .mockImplementation((id, visible, tab, opts) =>
      hide(id, visible, tab, {
        ...opts,
        check: () => {
          opts?.check?.()
          if (!visible) {
            land()
          }
        }
      })
    )
}

it('retires an old non-Worker bot tab while its conversation still accepts mail', () =>
  withSettledBotChat(async ({ rig, ctx, runtime, bot, sessionId }) => {
    expect(await closeFinishedAgentChats(ctx, { ...options, probe: true })).toEqual({
      candidates: 1,
      closed: 0,
      skipped: 0,
      skippedByReason: {}
    })
    expect(rig.host.isSessionTabVisible(sessionId)).toBe(true)
    expect(await closeFinishedAgentChats(ctx, options)).toMatchObject({ candidates: 1, closed: 1 })
    expect(rig.host.isSessionTabVisible(sessionId)).toBe(false)
    expect(rig.store.getConversation(sessionId)?.lastTurn?.reply).toBe('Saved reply')
    expect(botChatTakingMailNow(runtime, bot, sessionId)?.sessionId).toBe(sessionId)
  }))

it('keeps the host tab of a chat that belongs to a teammate', () =>
  withSettledBotChat(async ({ rig, runtime, ctx, sessionId }) => {
    vi.spyOn(runtime, 'chatTabPersonOf').mockReturnValue('no-one')
    expect(await closeFinishedAgentChats(ctx, options)).toMatchObject({
      closed: 0,
      skippedByReason: { user_opened: 1 }
    })
    expect(rig.host.getSessionTabId(sessionId)).not.toBeNull()
  }))

it('keeps the tab when a selection lands while the journal write is pending', () =>
  withSettledBotChat(async ({ rig, ctx, runtime, sessionId }) => {
    let reads = 0
    // Reads 1 and 2 are the inspection and the admission inside the write; read 3 follows the write.
    vi.spyOn(runtime, 'readChatCloseProtection').mockImplementation(() =>
      ++reads >= 3 ? 'focused' : null
    )
    expect(await closeFinishedAgentChats(ctx, options)).toMatchObject({ candidates: 1, closed: 0 })
    expect(rig.host.isSessionTabVisible(sessionId)).toBe(true)
  }))

it('keeps a chat whose window reports an unsent draft, or cannot say, however long it has rested', () =>
  withSettledBotChat(async ({ rig, ctx, runtime, sessionId }) => {
    const probe = vi.spyOn(runtime, 'probeChatCloseDraft')
    probe.mockResolvedValue('draft')
    expect(await closeFinishedAgentChats(ctx, { ...options, probe: true })).toEqual({
      candidates: 0,
      closed: 0,
      skipped: 1,
      skippedByReason: { draft: 1 }
    })
    expect(await closeFinishedAgentChats(ctx, options)).toMatchObject({ closed: 0, skipped: 1 })
    expect(rig.host.isSessionTabVisible(sessionId)).toBe(true)
    expect(probe).toHaveBeenCalledWith(sessionId, expect.any(Array))
    probe.mockResolvedValue('unavailable')
    expect(await closeFinishedAgentChats(ctx, options)).toMatchObject({
      closed: 0,
      skippedByReason: { unverified: 1 }
    })
    expect(rig.host.isSessionTabVisible(sessionId)).toBe(true)
  }))

it('hides the tab at the journal write, then restores it under its own id when a draft appears after', () =>
  withSettledBotChat(async ({ rig, ctx, runtime, sessionId }) => {
    let probes = 0
    // A mutating call asks once before the write (probe 1) and once after it (probe 2).
    vi.spyOn(runtime, 'probeChatCloseDraft').mockImplementation(async () =>
      ++probes >= 2 ? 'draft' : 'clean'
    )
    const tabId = rig.host.getSessionTabId(sessionId)
    expect(tabId).toEqual(expect.any(String))
    const visibility = vi.spyOn(rig.host, 'setSessionTabVisibility')
    expect(await closeFinishedAgentChats(ctx, options)).toMatchObject({ candidates: 1, closed: 0 })
    expect(probes).toBe(2)
    // The first call is the journal write that hides it; the second brings it back under the captured id.
    expect(visibility.mock.calls.map(([, visible, id]) => [visible, id])).toEqual([
      [false, undefined],
      [true, tabId]
    ])
    expect(rig.host.isSessionTabVisible(sessionId)).toBe(true)
  }))

it('reports a failed restore after the hide instead of a changed chat', () =>
  withSettledBotChat(async ({ rig, ctx, runtime, sessionId }) => {
    let probes = 0
    vi.spyOn(runtime, 'probeChatCloseDraft').mockImplementation(async () =>
      ++probes >= 2 ? 'draft' : 'clean'
    )
    const warn = vi.spyOn(rig.host.deps.logger, 'warn')
    const hide = rig.host.setSessionTabVisibility.bind(rig.host)
    vi.spyOn(rig.host, 'setSessionTabVisibility').mockImplementation((id, visible, tab, opts) =>
      visible ? Promise.reject(new Error('restore failed')) : hide(id, visible, tab, opts)
    )
    expect(await closeFinishedAgentChats(ctx, options)).toMatchObject({
      closed: 0,
      skippedByReason: { close_failed: 1 }
    })
    expect(warn).toHaveBeenCalledWith(
      'closing a chat tab failed',
      expect.objectContaining({ sessionId })
    )
  }))

it('accepts a chat whose tab and status carry another spelling of its worktree', () =>
  withSettledBotChat(
    async ({ rig, ctx, runtime, sessionId }) => {
      const alias = 'folder:repo-1::/v/\u30d5\u309a/task'
      const tabId = rig.host.getSessionTabId(sessionId)!
      vi.mocked(runtime.captureStructuredAgentSessionPresentation).mockReturnValue({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the closer reads only the tab id and worktree of the captured row.
        raw: { tabId, worktreeId: alias } as never,
        saved: []
      })
      const [status] = agentHookServer.getPublicStatusSnapshotForPane(chatPaneKey(sessionId))
      vi.spyOn(agentHookServer, 'getPublicStatusSnapshotForPane').mockReturnValue([
        { ...status!, worktreeId: alias }
      ])
      expect(await closeFinishedAgentChats(ctx, { ...options, probe: true })).toMatchObject({
        candidates: 1
      })
    },
    { folderWorkspaceId: 'repo-1::/v/\u30d7/task' }
  ))

it('drops the journal hide when a phone selects the tab after admission but before the write commits', () =>
  withSettledBotChat(async ({ rig, ctx, runtime, bot, sessionId }) => {
    const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
    const tabId = rig.host.getSessionTabId(sessionId)
    expect(tabId).toEqual(expect.any(String))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a frame with the chat's own tab in its workspace is all the selection store reads.
    const frame = { worktree: workspaceId, tabs: [{ id: tabId }], tabGroups: [] } as never
    const visibility = landBeforeHideCommits(rig, () =>
      selectionsOf(runtime).activate(frame, 'phone', tabId!)
    )
    expect(await closeFinishedAgentChats(ctx, options)).toMatchObject({ candidates: 1, closed: 0 })
    // No durable hide and no compensating restore: the selection won at the write itself.
    expect(visibility.mock.calls.map(([, visible]) => visible)).toEqual([false])
    expect(rig.host.isSessionTabVisible(sessionId)).toBe(true)
    // The journal never held the hide, so a restart before any compensation finds the tab, not a retired one.
    expect(rig.store.listVisibleSessionIds()).toContain(sessionId)
  }))

it('drops the journal hide when the desktop window selects the tab before the write commits', () =>
  withSettledBotChat(async ({ rig, ctx, runtime, bot, sessionId }) => {
    const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
    const tabId = rig.host.getSessionTabId(sessionId)!
    // The window's live graph lands with the tab active; the profile save has not.
    landBeforeHideCommits(rig, () =>
      runtime.storeMobileSessionSnapshot(workspaceId, {
        worktree: workspaceId,
        publicationEpoch: 'desktop',
        snapshotVersion: 1,
        activeGroupId: null,
        activeTabId: tabId,
        activeTabType: 'agent-session',
        tabGroups: [],
        tabs: [
          {
            type: 'agent-session',
            id: tabId,
            title: 'Bot chat',
            sessionId,
            agent: 'claude',
            isActive: true
          }
        ]
      })
    )
    expect(await closeFinishedAgentChats(ctx, options)).toMatchObject({ candidates: 1, closed: 0 })
    expect(rig.store.listVisibleSessionIds()).toContain(sessionId)
  }))

it('keeps the exact tab when a client selection lands while the window reply is still held', () =>
  withSettledBotChat(async ({ rig, ctx, runtime, sessionId }) => {
    vi.mocked(runtime.readChatCloseRevision).mockRestore()
    let probes = 0
    let release: (verdict: 'clean') => void = () => {}
    vi.spyOn(runtime, 'probeChatCloseDraft').mockImplementation(() => {
      if (++probes === 1) {
        return Promise.resolve('clean')
      }
      // The post-write reply is held; a paired client selects while it is outstanding.
      return new Promise((resolve) => {
        release = resolve
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the write counter matters here; an empty frame is the smallest snapshot the store accepts.
        const frame = { worktree: 'w', tabs: [], tabGroups: [] } as never
        selectionsOf(runtime).activate(frame, 'phone', 'tab-1')
      })
    })
    const closing = closeFinishedAgentChats(ctx, options)
    await vi.waitFor(() => expect(probes).toBe(2))
    release('clean')
    expect(await closing).toMatchObject({ candidates: 1, closed: 0 })
    expect(rig.host.isSessionTabVisible(sessionId)).toBe(true)
  }))

it('does not count phone drafts as covered by the window answer', () =>
  withSettledBotChat(async ({ runtime, sessionId }) => {
    vi.mocked(runtime.readChatCloseProtection).mockRestore()
    const workspaceId = folderWorkspaceKey('w1')
    stubSavedTab(runtime, sessionId, workspaceId)
    const read = () => runtime.readChatCloseProtection(sessionId, workspaceId, new Set(['tab-1']))
    expect(read()).toBeNull()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a one-tab frame is the smallest snapshot the store keeps a state for; only the worktree id and tab id matter.
    const frame = { worktree: workspaceId, tabs: [{ id: 'other-tab' }], tabGroups: [] } as never
    // First projection only, no session.tabs.activate: the phone can already type into what it shows.
    selectionsOf(runtime).project(frame, 'phone')
    expect(read()).toBe('paired_client')
  }))

it('keeps every workspace protected while a phone paired before the upgrade stays paired', () =>
  withSettledBotChat(async ({ runtime, sessionId }) => {
    vi.mocked(runtime.readChatCloseProtection).mockRestore()
    const workspaceId = folderWorkspaceKey('w1')
    stubSavedTab(runtime, sessionId, workspaceId)
    let unrecordedPhonePaired = true
    runtime.setUnrecordedPhoneExposureSource(() => unrecordedPhonePaired)
    const read = () => runtime.readChatCloseProtection(sessionId, workspaceId, new Set(['tab-1']))
    // No projection ever reached this host's store, yet the phone may hold a draft from the older host.
    expect(read()).toBe('paired_client')
    unrecordedPhonePaired = false
    expect(read()).toBeNull()
  }))

it('answers clean for a host with no desktop and unavailable for a desktop without a window', async () => {
  const { getRuntimeDesktopSurface, setRuntimeDesktopSurface } =
    await import('../construction/runtime-desktop-surface')
  const h = createOrchestrationRpcHarness()
  const { runtime } = h.setup(false)
  const surface = getRuntimeDesktopSurface()
  try {
    setRuntimeDesktopSurface(null)
    expect(await runtime.probeChatCloseDraft('s', ['t'])).toBe('clean')
    setRuntimeDesktopSurface({ ...surface, sendToRenderers: () => {} })
    expect(await runtime.probeChatCloseDraft('s', ['t'])).toBe('unavailable')
  } finally {
    setRuntimeDesktopSurface(surface)
    h.cleanup()
  }
})

it('keeps the tab when anything that guards it was written during the close, even if it reads clean again', () =>
  withSettledBotChat(async ({ rig, ctx, runtime, sessionId }) => {
    let reads = 0
    // A selection and its undoing leave the protection null at every read; only the revision shows it.
    vi.spyOn(runtime, 'readChatCloseRevision').mockImplementation(() => `${reads++ >= 2 ? 1 : 0}`)
    expect(await closeFinishedAgentChats(ctx, options)).toMatchObject({ candidates: 1, closed: 0 })
    expect(runtime.readChatCloseProtection).toHaveBeenCalled()
    expect(rig.host.isSessionTabVisible(sessionId)).toBe(true)
  }))

async function attachChat(rig: Rig, sessionId: SessionId, bot: Bot) {
  const attach = await rig.host.attach(
    QUEUED_RIG_CALLER,
    hostTestAttachParams(null, {
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
        workspaceKind: 'folder'
      },
      envelope: {
        sessionId,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      }
    })
  )
  expect(attach).toMatchObject({ ok: true })
  await rig.host.setSessionTabVisibility(sessionId, true)
}

it('refuses a settled chat of another bot to a valid bot caller', () =>
  withSettledBotChat(async ({ rig, ctx, runtime, bot, sessionId }) => {
    const botA = makeTestBot({ id: 'bot-a', folderWorkspaceId: 'wa' })
    const callerId = testOrcaSessionId('0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d')
    await attachChat(rig, callerId, botA)
    vi.spyOn(runtime.bots, 'list').mockReturnValue([bot, botA])
    vi.spyOn(runtime.bots, 'enabled').mockReturnValue(true)
    vi.spyOn(botToolRelay, 'botOf').mockReturnValue(botA.id)
    const caller = { callerSessionId: callerId, botToken: 'bot-a-token' }

    expect(await closeFinishedBotChat(ctx, { ...caller, sessionId, probe: true })).toMatchObject({
      reason: 'foreign_bot'
    })
    expect(await closeFinishedBotChat(ctx, { ...caller, sessionId })).toMatchObject({
      reason: 'foreign_bot'
    })
    expect(rig.host.isSessionTabVisible(sessionId)).toBe(true)
  }))

it('keeps the Home Chat and the session it continued into after /clear', () =>
  withSettledBotChat(async ({ rig, ctx, runtime, bot, sessionId: homeId }) => {
    const successorId = testOrcaSessionId('5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a')
    await attachChat(rig, successorId, bot)
    vi.spyOn(runtime.bots, 'list').mockReturnValue([{ ...bot, chatSessionId: homeId }])
    vi.spyOn(rig.store, 'latestClearedFrom').mockImplementation((id) =>
      id === successorId ? homeId : null
    )
    expect(await closeFinishedAgentChats(ctx, { ...options, probe: true })).toEqual({
      candidates: 0,
      closed: 0,
      skipped: 2,
      skippedByReason: { home: 2 }
    })
  }))

it.each([
  ['its own spelling', 'repo-1::/v/\u30d7/task'],
  ['another spelling', 'repo-1::/v/\u30d5\u309a/task']
])('reads a focus or pin saved under %s of the worktree', (_, savedUnder) =>
  withSettledBotChat(async ({ runtime, sessionId }) => {
    vi.mocked(runtime.readChatCloseProtection).mockRestore()
    vi.mocked(runtime.readChatCloseRevision).mockRestore()
    const worktree = 'repo-1::/v/\u30d7/task'
    const read = (extra?: SavedTabExtra) => {
      stubSavedTab(runtime, sessionId, savedUnder, extra)
      return {
        revision: runtime.readChatCloseRevision(sessionId, worktree),
        protection: runtime.readChatCloseProtection(sessionId, worktree, new Set(['tab-1']))
      }
    }
    const rested = read()
    expect(read()).toEqual(rested)
    expect(rested.protection).toBeNull()
    for (const [extra, protection] of [
      [{ lastFocusedAt: 1_700_000_000_000 }, 'focused'],
      [{ isPinned: true }, 'pinned']
    ] as const) {
      const moved = read(extra)
      expect(moved.protection).toBe(protection)
      expect(moved.revision).not.toBe(rested.revision)
    }
  })
)

it('reads a live chat row published under another spelling of the same worktree as that chat', () =>
  withSettledBotChat(async ({ runtime }) => {
    // Not the rig's bot chat, which already lives in another workspace.
    const sessionId = 'alias-chat'
    vi.mocked(runtime.readChatCloseProtection).mockRestore()
    const nfc = 'repo-1::/v/\u30d7/task'
    const nfd = 'repo-1::/v/\u30d5\u309a/task'
    const published = new MobileSessionSnapshotsByWorktree()
    projectStructuredSessionTab(
      {
        mobileSessionTabsByWorktree: published,
        storeMobileSessionSnapshot: (worktreeId, snapshot) => {
          published.set(worktreeId, snapshot)
          return snapshot
        },
        reopenClosedMobileSessionTab: () => {}
      },
      { workspaceId: nfd, sessionId, agent: 'claude', activate: false },
      () => {}
    )
    runtime.mobileSessionTabsByWorktree.set(nfd, published.get(nfd)!)
    const tabId = published.get(nfd)!.tabs.find((tab) => tab.type === 'agent-session')!.id
    stubSavedTab(runtime, sessionId, nfd, { id: tabId, isPinned: true })
    expect(runtime.readChatCloseProtection(sessionId, nfc, new Set([tabId]))).toBe('pinned')
  }))
