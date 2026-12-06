import { describe, expect, it } from 'vitest'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import { projectStructuredSessionTab } from './structured-session-tab-publication'
import { projectVisibleStructuredSessionTabsBatch } from './structured-session-recovery-tab-projection'

const WORKTREE = 'repo::/repo'
const SESSION = 'sess-1'

function snapshot(
  tabs: RuntimeMobileSessionTabsSnapshot['tabs']
): RuntimeMobileSessionTabsSnapshot {
  return {
    worktree: WORKTREE,
    publicationEpoch: 'epoch',
    snapshotVersion: 1,
    activeGroupId: 'group',
    activeTabId: null,
    activeTabType: null,
    tabGroups: [{ id: 'group', activeTabId: null, tabOrder: tabs.map((tab) => tab.id) }],
    tabs
  }
}

function runtimeWith(initial?: RuntimeMobileSessionTabsSnapshot) {
  const snapshots = new Map(initial ? [[WORKTREE, initial]] : [])
  const emitted: RuntimeMobileSessionTabsSnapshot[] = []
  return {
    mobileSessionTabsByWorktree: snapshots,
    storeMobileSessionSnapshot: (worktree: string, next: RuntimeMobileSessionTabsSnapshot) => {
      snapshots.set(worktree, next)
      return next
    },
    reopenClosedMobileSessionTab: () => {},
    resolveLocalStructuredSessionSnapshotWorktreeId: () => WORKTREE,
    resolveLocalStructuredSessionSnapshotDestination: () => WORKTREE,
    mainLayoutTabOfRow: (_worktree: string, rowId: string) =>
      rowId === `agent-session:${SESSION}` ? 'chat-slot-0' : undefined,
    mainLayoutWorkspace: () => layoutWithSlots(1),
    emitted
  }
}

function layoutWithSlots(count: number): WorkspaceLayout {
  return {
    worktreeId: WORKTREE,
    tabs: Array.from({ length: count }, (_, index) => ({
      id: `chat-slot-${index}`,
      kind: 'agent-session' as const,
      entityId: SESSION,
      agentSessionAgent: 'codex' as const,
      createdAt: 0,
      customTitle: null,
      color: null
    })),
    groups: []
  }
}

const publish = (
  runtime: ReturnType<typeof runtimeWith>,
  input: Partial<Parameters<typeof projectStructuredSessionTab>[1]> = {}
) =>
  projectStructuredSessionTab(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the publication reads only the seeded runtime methods and snapshot map.
    runtime as unknown as Parameters<typeof projectStructuredSessionTab>[0],
    { workspaceId: WORKTREE, sessionId: SESSION, agent: 'codex', activate: false, ...input },
    (next) => runtime.emitted.push(next)
  )

describe('chat tab reference publication', () => {
  it('attaches an explicit real slot and never derives one from the session id', () => {
    const runtime = runtimeWith()
    publish(runtime, { tabId: 'agent-chat-tab-v1-reopened' })
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference).toEqual({
      unifiedTabId: 'agent-chat-tab-v1-reopened',
      kind: 'chat',
      orcaSessionId: SESSION
    })
    const aliasOnly = runtimeWith()
    aliasOnly.mainLayoutTabOfRow = () => undefined
    publish(aliasOnly)
    expect(
      aliasOnly.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference
    ).toBeUndefined()
  })

  it('upgrades a restored alias when the authoritative slot arrives, even without activation', () => {
    const runtime = runtimeWith(
      snapshot([
        {
          type: 'agent-session',
          id: `agent-session:${SESSION}`,
          title: 'Chat',
          sessionId: SESSION,
          agent: 'codex',
          isActive: false
        }
      ])
    )
    publish(runtime, { tabId: 'chat-slot-0' })
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference).toEqual({
      unifiedTabId: 'chat-slot-0',
      kind: 'chat',
      orcaSessionId: SESSION
    })
    expect(runtime.emitted).toHaveLength(1)
  })

  it('does not guess among multiple slots, but accepts an explicit disambiguating tabId', () => {
    const runtime = runtimeWith()
    runtime.mainLayoutWorkspace = () => layoutWithSlots(2)
    publish(runtime)
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference).toBeUndefined()
    publish(runtime, { tabId: 'chat-slot-1' })
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference).toEqual({
      unifiedTabId: 'chat-slot-1',
      kind: 'chat',
      orcaSessionId: SESSION
    })
  })

  it('never stamps a teammate rowId as a host slot', () => {
    const runtime = runtimeWith()
    publish(runtime, { rowId: 'teammate-row', tabId: 'chat-slot' })
    expect(runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference).toBeUndefined()
  })

  it('recovers only an unambiguous layout slot', () => {
    const recover = (runtime: ReturnType<typeof runtimeWith>) =>
      projectVisibleStructuredSessionTabsBatch(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recovery reads only the seeded runtime methods and snapshot map.
        runtime as unknown as Parameters<typeof projectVisibleStructuredSessionTabsBatch>[0],
        [{ sessionId: SESSION, workspaceId: WORKTREE, agent: 'codex' }],
        {
          readSavedOrder: false,
          getLocalSession: () => null,
          fallbackSavedOrder: () => undefined,
          reopenClosedTabs: () => {}
        }
      )
    const unique = runtimeWith()
    recover(unique)
    expect(unique.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference).toEqual({
      unifiedTabId: 'chat-slot-0',
      kind: 'chat',
      orcaSessionId: SESSION
    })
    const stale = runtimeWith(
      snapshot([
        {
          type: 'agent-session',
          id: `agent-session:${SESSION}`,
          title: 'Chat',
          sessionId: SESSION,
          agent: 'codex',
          isActive: false,
          tabReference: { unifiedTabId: 'old-slot', kind: 'chat', orcaSessionId: SESSION }
        }
      ])
    )
    recover(stale)
    expect(stale.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference).toEqual({
      unifiedTabId: 'chat-slot-0',
      kind: 'chat',
      orcaSessionId: SESSION
    })
    const ambiguous = runtimeWith()
    ambiguous.mainLayoutWorkspace = () => layoutWithSlots(2)
    recover(ambiguous)
    expect(
      ambiguous.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs[0]?.tabReference
    ).toBeUndefined()
  })
})
