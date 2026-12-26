// Perf contract guarding PR #62534: turn-end and sweep teammate-tab checks must not scan
// unrelated workspace snapshots or re-scan unchanged saved teammate lists.
import { describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { PersonChatTabs } from './person-chat-tabs'

const HOME = 'folder:home'
const LIST = personWorkspaceKey({
  folderWorkspaceId: 'home',
  botId: 'bot-1',
  accountId: 'usr_mate'
})

function emptySnapshot(worktree: string): RuntimeMobileSessionTabsSnapshot {
  return {
    worktree,
    publicationEpoch: 'e',
    snapshotVersion: 1,
    activeGroupId: null,
    activeTabId: null,
    activeTabType: null,
    tabs: []
  }
}

describe('PersonChatTabs performance contract (PR #62534)', () => {
  it('answers listsHolding and teammateHeldSessionIds without scanning unrelated workspace snapshots', () => {
    const snapshots = new Map<string, RuntimeMobileSessionTabsSnapshot>()
    for (let i = 0; i < 500; i += 1) {
      const worktree = `worktree:repo-${i}::main`
      snapshots.set(worktree, emptySnapshot(worktree))
    }
    const keysSpy = vi.spyOn(snapshots, 'keys')
    const iterSpy = vi.spyOn(snapshots, Symbol.iterator)

    const tabs = new PersonChatTabs({
      snapshots: () => snapshots,
      storeSnapshot: (list, snapshot) => (snapshots.set(list, snapshot), snapshot),
      emit: () => {},
      savedLists: () => undefined,
      saveChanges: async () => {},
      project: (input) => {
        const rows = (snapshots.get(input.workspaceId)?.tabs ?? []).filter(
          (tab) => tab.type !== 'agent-session' || tab.sessionId !== input.sessionId
        )
        snapshots.set(input.workspaceId, {
          ...emptySnapshot(input.workspaceId),
          tabs: [
            ...rows,
            {
              type: 'agent-session',
              id: input.rowId ?? input.sessionId,
              title: 'Chat',
              sessionId: input.sessionId,
              agent: input.agent,
              isActive: false
            }
          ]
        })
      },
      forgetTabs: () => {},
      restoring: () => {},
      agents: () => [{ id: 'bot-1', folderWorkspaceId: 'home' }]
    })

    // 1. Unheld session with 500 unrelated workspaces: zero snapshot map scans.
    expect(tabs.listsHolding(HOME, 'session-unheld')).toEqual([])
    expect(tabs.teammateHeldSessionIds().size).toBe(0)
    expect(keysSpy).toHaveBeenCalledTimes(0)
    expect(iterSpy).toHaveBeenCalledTimes(0)

    // 2. Teammate-held session: found in O(1) without scanning all workspaces.
    void tabs.open(LIST, { sessionId: 'session-held', agent: 'codex', activate: true })
    expect(tabs.listsHolding(HOME, 'session-held')).toEqual([LIST])
    expect([...tabs.teammateHeldSessionIds()]).toEqual(['session-held'])
    expect(keysSpy).toHaveBeenCalledTimes(0)
    expect(iterSpy).toHaveBeenCalledTimes(0)

    // 3. Closed teammate tab drops out immediately, still with zero snapshot map scans.
    void tabs.close(LIST, 'session-held')
    expect(tabs.listsHolding(HOME, 'session-held')).toEqual([])
    expect(tabs.teammateHeldSessionIds().size).toBe(0)
    expect(keysSpy).toHaveBeenCalledTimes(0)
    expect(iterSpy).toHaveBeenCalledTimes(0)
  })
})
