import { describe, expect, it } from 'vitest'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { projectStructuredSessionTab } from '../../session-tabs/chat/structured-session-tab-publication'
import { ClientSessionTabSelectionStore } from './client-session-tab-selection'
import type { PersistedMobileClientTabSelections } from '../../../../shared/orca-profiles/persisted-state-types'

const WORKTREE = 'wt-1'
const SESSION_ID = 'chat-1'
const CHAT_ID = `agent-session:${SESSION_ID}`

function hostWithSelections(worktree = WORKTREE) {
  const selections = new ClientSessionTabSelectionStore()
  const runtime = {
    mobileSessionTabsByWorktree: new MobileSessionSnapshotsByWorktree(),
    storeMobileSessionSnapshot(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot) {
      runtime.mobileSessionTabsByWorktree.set(worktreeId, snapshot)
      return snapshot
    },
    reopenClosedMobileSessionTab: (worktreeId: string, tabId: string) =>
      selections.reopenForAllClients(worktreeId, tabId)
  }
  const publishChat = () =>
    projectStructuredSessionTab(
      runtime,
      { workspaceId: worktree, sessionId: SESSION_ID, agent: 'claude', activate: false },
      () => {}
    )
  const frame = (): RuntimeMobileSessionTabsResult => {
    const stored = runtime.mobileSessionTabsByWorktree.get(worktree)!
    return { ...stored, tabs: stored.tabs.filter((tab) => tab.type === 'agent-session') }
  }
  const shown = (client: string) => selections.project(frame(), client).tabs.map((tab) => tab.id)
  return { selections, runtime, publishChat, frame, shown }
}

describe('closed chat tabs across clients', () => {
  it('shows a reopened chat to a client that missed its close, and hides stale echoes until then', () => {
    const host = hostWithSelections()
    host.publishChat()
    expect(host.shown('phone')).toEqual([CHAT_ID])

    // Closed while a stale frame still lists it: every client keeps it hidden.
    host.selections.forgetTabs(WORKTREE, [CHAT_ID])
    expect(host.shown('phone')).toEqual([])

    // The host drops the row and later reopens the same chat while the phone is away.
    const open = host.frame()
    host.runtime.storeMobileSessionSnapshot(WORKTREE, { ...open, tabs: [], tabGroups: [] })
    host.publishChat()

    expect(host.shown('phone')).toEqual([CHAT_ID])
  })

  it('moves its revision on every selection write, including one that leaves the selection unchanged', () => {
    const host = hostWithSelections()
    host.publishChat()
    const seen = [host.selections.revision()]
    host.selections.activate(host.frame(), 'phone', CHAT_ID)
    seen.push(host.selections.revision())
    host.selections.activate(host.frame(), 'phone', CHAT_ID)
    seen.push(host.selections.revision())
    host.selections.reopen(host.frame(), 'phone', CHAT_ID)
    seen.push(host.selections.revision())
    expect(new Set(seen).size).toBe(4)
  })

  it('counts a phone that only received the first projection as a client that may hold a draft', () => {
    const host = hostWithSelections()
    host.publishChat()
    expect(host.selections.hasClientSelection(WORKTREE)).toBe(false)
    // No session.tabs.activate: the phone just shows the chat from its first snapshot.
    expect(host.shown('phone')).toEqual([CHAT_ID])
    expect(host.selections.hasClientSelection(WORKTREE)).toBe(true)
    expect(host.selections.hasClientSelection('other-worktree')).toBe(false)
  })

  it('finds a client exposure and pick under another spelling of the same worktree', () => {
    const nfc = 'repo-1::/v/\u30d7/task'
    const nfd = 'repo-1::/v/\u30d5\u309a/task'
    const host = hostWithSelections(nfd)
    host.publishChat()
    host.selections.activate(host.frame(), 'phone', CHAT_ID)

    expect(host.selections.hasClientSelection(nfc)).toBe(true)
    expect(host.selections.hasSelectedTab(nfc, new Set([CHAT_ID]))).toBe(true)
  })

  it('writes a first pick durably, since the pick itself shows the workspace', () => {
    const host = hostWithSelections()
    host.publishChat()
    const durable: boolean[] = []
    host.selections.setPersistListener((_, options) => durable.push(options.durable))
    host.selections.activate(host.frame(), 'phone', CHAT_ID)
    host.selections.activate(host.frame(), 'phone', CHAT_ID)
    expect(durable).toEqual([true, false])
  })

  it.each([
    ['a first projection', (host: ReturnType<typeof hostWithSelections>) => host.shown('phone')],
    [
      'a first pick',
      (host: ReturnType<typeof hostWithSelections>) =>
        host.selections.activate(host.frame(), 'phone', CHAT_ID)
    ]
  ])('does not record %s whose durable write failed, so a retry writes it again', (_, expose) => {
    const host = hostWithSelections()
    host.publishChat()
    let failing = true
    const durable: boolean[] = []
    host.selections.setPersistListener((_state, options) => {
      durable.push(options.durable)
      if (failing && options.durable) {
        throw new Error('marker write failed')
      }
    })
    expect(() => expose(host)).toThrow('marker write failed')
    expect(host.selections.hasClientSelection(WORKTREE)).toBe(false)
    failing = false
    expose(host)
    expect(host.selections.hasClientSelection(WORKTREE)).toBe(true)
    expect(durable.filter(Boolean)).toHaveLength(2)
  })

  it('keeps a projection-only exposure across a host restart without pinning the phone to a tab', () => {
    const host = hostWithSelections()
    host.publishChat()
    const saved: {
      state: PersistedMobileClientTabSelections
      durable: boolean
    }[] = []
    host.selections.setPersistListener((state, { durable }) => saved.push({ state, durable }))
    // The phone only shows the chat it was first given, and may type a draft into it.
    expect(host.shown('phone')).toEqual([CHAT_ID])
    // Written durably as the projection is published, so a crash right after still knows.
    expect(saved.map(({ durable }) => durable)).toEqual([true])
    expect(host.shown('phone')).toEqual([CHAT_ID])
    expect(saved).toHaveLength(1)

    const restarted = new ClientSessionTabSelectionStore()
    restarted.hydrate(saved[0].state)
    expect(restarted.hasClientSelection(WORKTREE)).toBe(true)
    // Still an exposure, not a pick: the phone keeps following the host's selection.
    expect(restarted.serialize()).toEqual(host.selections.serialize())
    expect(restarted.shownTopLevelTabId(host.frame(), 'phone')).toBe(
      new ClientSessionTabSelectionStore().shownTopLevelTabId(host.frame(), 'phone')
    )
  })

  it('reopens a single client last closed tab cleanly', () => {
    const host = hostWithSelections()
    host.publishChat()
    expect(host.shown('phone')).toEqual([CHAT_ID])

    host.selections.forgetTabs(WORKTREE, [CHAT_ID])
    expect(host.shown('phone')).toEqual([])

    expect(
      host.selections.reopen(host.frame(), 'phone', CHAT_ID).tabs.map((tab) => tab.id)
    ).toEqual([CHAT_ID])
  })
})
