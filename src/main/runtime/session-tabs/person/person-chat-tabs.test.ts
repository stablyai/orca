// Teammate chat tabs share an ordered layout queue. A side chat's last close depends on saved views.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '#shared/workspace-session/teammate-homes-session-partition'
import {
  closeTrackedTopologyStores,
  emptyTerminalSessionProfile,
  openTopologyStore
} from '../../../persistence/terminal-topology/testing/terminal-topology-profile-fixture'
import { applyWindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'
import { createChatTabLayoutQueue } from '../chat/agent-session-tab-layout-queue'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { releasedChat } from '../../agent-session/records/agent-session-past-conversations.test-fixture'
import { seedTestAgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store-persistence.test-fixture'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../agent-session/records/agent-session-record-store-test-harness'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { personWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import type { ChatTabChange } from '../chat/agent-session-tab-layout'
import { projectStructuredSessionTab } from '../chat/structured-session-tab-publication'
import { MobileSessionSnapshotsByWorktree } from '../publication/mobile-session-snapshots-by-worktree'
import { PersonChatTabs, type PersonChatTabsHost } from './person-chat-tabs'
import { teammateTabListKey } from '../../../bots/team-share/teammate-rules'

const LIST = personWorkspaceKey({
  folderWorkspaceId: 'home',
  botId: 'bot-1',
  accountId: 'usr_mate'
})

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

type Layout = Pick<PersonChatTabsHost, 'savedLists' | 'saveChanges'>

function harness(immediate = false, layout?: Layout) {
  const snapshots = new MobileSessionSnapshotsByWorktree()
  const storeSnapshot = (list: string, snapshot: RuntimeMobileSessionTabsSnapshot) => (
    snapshots.set(list, snapshot),
    snapshot
  )
  const saved = new Set<string>()
  const queued: ChatTabChange[] = []
  const pending: (() => void)[] = []
  const tabs = new PersonChatTabs({
    snapshots: () => snapshots,
    storeSnapshot,
    emit: () => {},
    savedLists: () => undefined,
    // Each save lands when the test says, as a main-owned layout queue applies later.
    saveChanges: (_list, changes) => {
      queued.push(...changes)
      return new Promise<void>((resolve) => {
        const save = () => {
          for (const change of changes) {
            if ('open' in change) {
              saved.add(change.open.sessionId)
            } else {
              saved.delete(change.close)
            }
          }
          resolve()
        }
        if (immediate) {
          save()
        } else {
          pending.push(save)
        }
      })
    },
    ...layout,
    project: (input) =>
      projectStructuredSessionTab(
        {
          mobileSessionTabsByWorktree: snapshots,
          storeMobileSessionSnapshot: storeSnapshot,
          resolveLocalStructuredSessionSnapshotWorktreeId: (id) => id,
          hydrateHeadlessMobileSessionTabsFromWorkspaceSession: () => new Set(),
          reopenClosedMobileSessionTab: () => {}
        },
        input,
        () => {}
      ),
    forgetTabs: () => {},
    restoring: () => {},
    agents: () => [{ id: 'bot-1', folderWorkspaceId: 'home' }]
  })
  const live = () =>
    (snapshots.get(LIST)?.tabs ?? []).flatMap((tab) =>
      tab.type === 'agent-session' ? [tab.sessionId] : []
    )
  const landNext = async () => {
    await tick()
    pending.shift()?.()
    await tick()
  }
  return { tabs, saved, queued, live, landNext }
}

it('closes a chat opened just before, live at once and saved in call order', async () => {
  const h = harness()
  const opening = h.tabs.open(LIST, { sessionId: 's1', agent: 'codex', activate: true })
  expect(h.live()).toEqual(['s1'])
  const closing = h.tabs.close(LIST, 's1')

  expect(h.live()).toEqual([])
  expect(h.queued).toMatchObject([{ open: { sessionId: 's1' } }, { close: 's1' }])
  await h.landNext()
  await h.landNext()
  await Promise.all([opening, closing])
  expect([...h.saved]).toEqual([])
})

it('closes a teammate’s tab for a chat whose open is still saving', async () => {
  const h = harness()
  void h.tabs.open(LIST, { sessionId: 's1', agent: 'codex', activate: true })
  const person = teammateTabListKey({ botId: 'bot-1', accountId: 'usr_mate' })

  const closing = h.tabs.closeTeammateTab(person, 'folder:home', 'agent-session:s1', {})

  expect(h.live()).toEqual([])
  await h.landNext()
  await h.landNext()
  expect(await closing).toMatchObject({ closed: true, retirementConfirmed: true })
  expect(h.live()).toEqual([])
  expect(h.queued).toMatchObject([{ open: { sessionId: 's1' } }, { close: 's1' }])
})

describe('closing a shared side chat', () => {
  let directory: string
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'orca-side-'))
  })
  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await closeTrackedTopologyStores()
    await closeTestAgentSessionRecordStores()
    await rm(directory, { recursive: true, force: true })
  })

  async function sideChatViews(layout?: Layout) {
    const sessionId = '0dc3738f-c30b-4388-84df-9f686ca035ba'
    const record = releasedChat(sessionId, 'claude', ['source'], {
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'folder:home',
        workspaceKind: 'folder'
      },
      forkedFrom: {
        sessionId: 'orca-side-v1-0dc3738f-c30b-4388-84df-9f686ca035ba',
        itemId: 'reply',
        childBoundary: { kind: 'start' },
        sideChat: 'open'
      }
    })
    await seedTestAgentSessionRecordStore(directory, { records: [record] })
    const store = await openTestAgentSessionRecordStore(directory)
    await store.showSessionTabs([sessionId])
    const { retireCapturedStructuredSessionSurface } =
      await import('../../agent-session/lifecycle/structured-agent-session-close')
    const mate = { botId: 'bot-1', accountId: 'usr_mate' }
    const { tabs, saved, live } = harness(true, layout)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test runs only the captured close against a real tab table.
    const host = {
      deps: { store },
      tabs: store,
      publishConversationName: () => {}
    } as unknown as Parameters<typeof retireCapturedStructuredSessionSurface>[0]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supply just the other person's tab and an empty owner presentation.
    const runtime = {
      parts: {
        chats: {
          chatTabPeople: () => tabs.people(sessionId),
          currentLocalStructuredSessionPresentation: () => null,
          removeCapturedStructuredSessionSavedTabs: () => {}
        }
      }
    } as unknown as Parameters<typeof retireCapturedStructuredSessionSurface>[3]
    const close = () =>
      retireCapturedStructuredSessionSurface(
        host,
        sessionId,
        {
          tableId: store.getSessionTabId(sessionId),
          presentation: { raw: null, saved: [] }
        },
        runtime,
        false,
        false,
        'user-close'
      )

    setStructuredAgentSessionHost(host)
    return {
      store,
      sessionId,
      close,
      state: () => store.getRecord(sessionId)?.forkedFrom?.sideChat,
      live,
      saved,
      openMate: () => tabs.open(LIST, { sessionId, agent: 'claude', activate: true }),
      openOther: (activate: boolean) =>
        tabs.open(LIST, { sessionId: 'other', agent: 'claude', activate }),
      removeMate: () => tabs.close(LIST, sessionId),
      holds: () => tabs.holds(LIST, sessionId) && saved.has(sessionId),
      closeMate: () =>
        tabs.closeTeammateTab(
          teammateTabListKey(mate),
          'folder:home',
          `agent-session:${sessionId}`,
          {}
        ),
      closeById: () => tabs.closeFor([teammateTabListKey(mate)], sessionId, true)
    }
  }

  it('keeps the teammate view retryable when the layout queue only logs a refused close', async () => {
    const profile = await openTopologyStore(directory, emptyTerminalSessionProfile())
    const savedLists = () => profile.getWorkspaceSession(TEAMMATE_HOMES_SESSION_PARTITION)
    const saved = () => savedLists().unifiedTabs?.[LIST]?.map((tab) => tab.entityId) ?? []
    let writable = true
    const queue = createChatTabLayoutQueue({
      sessionOf: savedLists,
      hostIdOf: () => TEAMMATE_HOMES_SESSION_PARTITION,
      apply: (command, run) =>
        applyWindowLayoutCommand(
          profile,
          () => (writable ? [TEAMMATE_HOMES_SESSION_PARTITION] : []),
          command,
          {},
          run
        )
    })
    const h = await sideChatViews({
      savedLists,
      saveChanges: (worktreeId, changes) => queue(changes.map((change) => ({ worktreeId, change })))
    })
    await h.openMate()
    expect(saved()).toEqual([h.sessionId])
    writable = false
    await expect(h.closeMate()).rejects.toThrow('Could not save the side chat tab close')
    expect(h.live()).toEqual([h.sessionId])
    expect(saved()).toEqual([h.sessionId])
    expect(h.store.isSessionTabVisible(h.sessionId)).toBe(true)

    writable = true
    await expect(h.closeMate()).resolves.toMatchObject({ retirementConfirmed: true })
    expect(h.live()).toEqual([])
    expect(saved()).toEqual([])
    expect(h.state()).toBe('open')
    await h.close()
    expect(h.state()).toBe('closed')
  })

  it.each([false, true])(
    'closes the last view across another tab publication (activate: %s)',
    async (activate) => {
      const h = await sideChatViews()
      if (activate) {
        await h.openOther(false)
      }
      await h.openMate()
      await h.close()
      const closing = h.closeMate()
      await h.openOther(activate)
      expect(await closing).toMatchObject({ retirementConfirmed: true })
      expect(h.live()).toEqual(['other'])
      expect([...h.saved]).toEqual(['other'])
      expect(h.state()).toBe('closed')
    }
  )

  it('refuses a queued close after the same chat reopens under its old tab id', async () => {
    const h = await sideChatViews()
    await h.openMate()
    await h.close()
    const closing = h.closeMate()
    const removed = h.removeMate()
    await h.openMate()
    await removed
    expect(await closing).toMatchObject({ refused: true, refusalReason: 'stale-publication' })
    expect(h.holds()).toBe(true)
    expect(h.state()).toBe('open')
  })

  it('keeps a teammate admitted before the write and never accepts a view during retirement', async () => {
    const h = await sideChatViews()
    const first = h.close()
    await h.openMate()
    await first
    expect(h.state()).toBe('open')
    await h.store.setSessionTabVisibility(h.sessionId, true)
    await h.closeMate()
    const db = await openTestAgentSessionDatabase(directory)
    const effects = db.effects.bind(db)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    db.effects = async (writes) => {
      db.effects = effects
      entered.resolve()
      await release.promise
      return effects(writes)
    }
    const closing = h.close()
    await entered.promise
    try {
      expect(h.openMate).toThrow('agent_session_identity_required')
      expect(h.holds()).toBe(false)
    } finally {
      release.resolve()
      await closing
    }
    expect(h.state()).toBe('closed')
  })

  it('keeps the last tab retryable after a retirement failure and ignores a close without a view', async () => {
    const h = await sideChatViews()
    await h.store.setSessionTabVisibility(h.sessionId, false)
    await h.closeById()
    await h.close()
    expect(h.state()).toBe('open')
    await h.openMate()
    const db = await openTestAgentSessionDatabase(directory)
    const effects = db.effects.bind(db)
    db.effects = async () => {
      db.effects = effects
      throw new Error('write failed')
    }
    await expect(h.closeMate()).rejects.toThrow('write failed')
    expect(h.holds()).toBe(true)
    await h.closeMate()
    expect(h.state()).toBe('closed')
  })

  it('retires the last view when the teammate closes during the owner write', async () => {
    const h = await sideChatViews()
    await h.openMate()
    const db = await openTestAgentSessionDatabase(directory)
    const effects = db.effects.bind(db)
    let mateClose: ReturnType<typeof h.closeMate> | undefined
    db.effects = async (writes) => {
      db.effects = effects
      mateClose = h.closeMate()
      return effects(writes)
    }
    await h.close()
    await mateClose
    expect(h.holds()).toBe(false)
    expect(h.state()).toBe('closed')
    await h.store.showSessionTabs([h.sessionId])
    expect(h.store.listVisibleSessionIds()).toEqual([])
  })
})
