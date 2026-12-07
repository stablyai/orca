// Differential and edge-case correctness contracts for batched chat-tab layout updates:
// 1) 40-seed differential against sequential applyLayoutCommand (0/40 end-state diffs).
// 2) Batch-throw fallback to per-change application so one bad change cannot drop a batch.
// 3) Shared load-valid repo rule (registered, staged-migration, paired-host repos).
// 4) Split-workspace owner placement for ungrouped batched opens.

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { layoutGroupsVisibility } from '../../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { loadValidRepoIds } from '../../../persistence/restoring-sessions/valid-load-repo-ids'
import { LayoutCommandPersistence } from '../../../persistence/terminal-topology/layout-command-persistence'
import { applyChatTabBatchToSession } from '../../../persistence/terminal-topology/pane-admission/chat-tab-batch-admission'
import type { ChatTabChange } from './agent-session-tab-layout'
import {
  createChatTabLayoutQueue,
  type QueuedChatTabChange
} from './agent-session-tab-layout-queue'
import {
  buildPartitionChatTabBatches,
  filterRestorableStartupChatTabChanges
} from './startup-chat-tab-batch'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const leafId = (n: number): string =>
  `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`

function stripCreatedAt(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (field, item) => (field === 'createdAt' ? 0 : item)))
}

function cloneSessionsMap(
  sessions: ReadonlyMap<ExecutionHostId, WorkspaceSessionState>
): Map<ExecutionHostId, WorkspaceSessionState> {
  return new Map(
    [...sessions.entries()].map(([hostId, session]) => [hostId, structuredClone(session)])
  )
}

function createMemoryPersistence(sessions: Map<ExecutionHostId, WorkspaceSessionState>) {
  let durableCommits = 0
  const dirtyDomains = new Set<string>()
  const remoteHostIds: ExecutionHostId[] = []
  const workspaceSessionsByHostId: Record<string, WorkspaceSessionState> = {}
  for (const [hostId, session] of sessions) {
    if (hostId !== LOCAL_EXECUTION_HOST_ID) {
      remoteHostIds.push(hostId)
      workspaceSessionsByHostId[hostId] = session
    }
  }
  const state = {
    get workspaceSession() {
      return sessions.get(LOCAL_EXECUTION_HOST_ID)!
    },
    set workspaceSession(value: WorkspaceSessionState) {
      sessions.set(LOCAL_EXECUTION_HOST_ID, value)
    },
    workspaceSessionsByHostId,
    ui: {},
    sshRemotePtyLeases: {}
  }
  const syncPartition = (hostId: string): WorkspaceSessionState =>
    hostId === LOCAL_EXECUTION_HOST_ID
      ? state.workspaceSession
      : state.workspaceSessionsByHostId[hostId]!

  const sessionOps = {
    getAllWorkspaceSessionPartitionIds: () => [LOCAL_EXECUTION_HOST_ID, ...remoteHostIds],
    getWorkspaceSession: (hostId?: string | null) =>
      syncPartition(hostId ?? LOCAL_EXECUTION_HOST_ID)
  }

  const persistence = new LayoutCommandPersistence(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal PersistedState slice used by LayoutCommandPersistence.
      state: state as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tracks dirty domain names written during the in-memory harness.
      dirtyProfileStateDomains: dirtyDomains as never,
      writesFrozen: false,
      ptyBindingGenerations: new Map(),
      heldLayouts: new Map(),
      runDurableMutation: async (mutate) => {
        const result = mutate()
        if (result.persist !== false) {
          durableCommits++
          dirtyDomains.clear()
        }
        return result.value
      }
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: LayoutCommandPersistence only reads getAllWorkspaceSessionPartitionIds and getWorkspaceSession.
    sessionOps as never
  )

  return {
    persistence,
    getSession: (hostId: ExecutionHostId) => syncPartition(hostId),
    durableCommits: () => durableCommits
  }
}

describe('chat-tab batch differential and edge-case invariants', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('matches sequential applyLayoutCommand across 40 randomized seeds (split groups, placements, reopened ids, open-then-close, duplicates)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const createRng = (seed: number) => {
      let state = seed >>> 0
      return () => {
        state = (state + 0x6d2b79f5) >>> 0
        let t = Math.imul(state ^ (state >>> 15), 1 | state)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
      }
    }

    const hostIds: ExecutionHostId[] = [
      LOCAL_EXECUTION_HOST_ID,
      toSshExecutionHostId('remote-1'),
      toSshExecutionHostId('remote-2')
    ]
    let diffs = 0

    for (let seed = 1; seed <= 40; seed++) {
      const rand = createRng(seed * 7919)
      const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!
      const sessionsByHost = new Map<ExecutionHostId, WorkspaceSessionState>(
        hostIds.map((id) => [
          id,
          {
            ...getDefaultWorkspaceSession(),
            unifiedTabs: {},
            tabGroups: {},
            tabGroupLayouts: {},
            activeGroupIdByWorktree: {},
            activeTabIdByWorktree: {}
          }
        ])
      )
      const hostByWorktree = new Map<string, ExecutionHostId>()
      const worktrees: string[] = []
      const existingChats: { worktreeId: string; sessionId: string; tabId: string }[] = []
      const groupsByWorktree = new Map<string, string[]>()
      const tabsByWorktree = new Map<string, string[]>()

      for (let i = 0; i < 40; i++) {
        const hostId = hostIds[i % hostIds.length]!
        const worktreeId = `repo-${i % 8}::/wt/${seed}-${i}`
        hostByWorktree.set(worktreeId, hostId)
        worktrees.push(worktreeId)
        const session = sessionsByHost.get(hostId)!
        // Leave ~20% of workspaces with no layout at all.
        if (rand() < 0.2) {
          continue
        }
        const split = rand() < 0.45
        const g0 = `g-${seed}-${i}-0`
        const g1 = `g-${seed}-${i}-1`
        const groupIds = split ? [g0, g1] : [g0]
        groupsByWorktree.set(worktreeId, groupIds)
        const tabIds: string[] = []
        const unified: Tab[] = []
        const termTabs: WorkspaceSessionState['tabsByWorktree'][string] = []
        const groupOrders = new Map<string, string[]>(groupIds.map((g) => [g, []]))

        for (let gIdx = 0; gIdx < groupIds.length; gIdx++) {
          const groupId = groupIds[gIdx]!
          const termId = `t-${seed}-${i}-${gIdx}`
          const leaf = leafId(seed * 1000 + i * 10 + gIdx)
          termTabs.push({
            id: termId,
            ptyId: `pty-${seed}-${i}-${gIdx}`,
            worktreeId,
            title: `T${gIdx}`,
            customTitle: null,
            color: null,
            sortOrder: gIdx,
            createdAt: 1
          })
          session.terminalLayoutsByTabId[termId] = {
            root: { type: 'leaf', leafId: leaf },
            activeLeafId: leaf,
            expandedLeafId: null,
            ptyIdsByLeafId: { [leaf]: `pty-${seed}-${i}-${gIdx}` }
          }
          unified.push({
            id: termId,
            entityId: termId,
            groupId,
            worktreeId,
            executionHostId: hostId,
            contentType: 'terminal',
            label: `T${gIdx}`,
            customLabel: null,
            color: null,
            sortOrder: gIdx,
            createdAt: 1
          })
          groupOrders.get(groupId)!.push(termId)
          tabIds.push(termId)
        }

        const chatCount = Math.floor(rand() * 3)
        for (let c = 0; c < chatCount; c++) {
          const sessionId = `init-${seed}-${i}-${c}`
          const reopened = rand() < 0.4
          const tabId = reopened
            ? `agent-chat-tab-v1-init-${seed}-${i}-${c}`
            : structuredAgentSessionTabId(sessionId)
          const groupId = pick(groupIds)
          unified.push({
            id: tabId,
            entityId: sessionId,
            groupId,
            worktreeId,
            executionHostId: hostId,
            contentType: 'agent-session',
            agentSessionAgent: rand() < 0.5 ? 'codex' : 'claude',
            label: sessionId,
            customLabel: null,
            color: null,
            sortOrder: unified.length,
            createdAt: 2
          })
          groupOrders.get(groupId)!.push(tabId)
          tabIds.push(tabId)
          existingChats.push({ worktreeId, sessionId, tabId })
        }

        session.tabsByWorktree[worktreeId] = termTabs
        session.unifiedTabs![worktreeId] = unified
        session.tabGroups![worktreeId] = groupIds.map((id) => ({
          id,
          worktreeId,
          activeTabId: groupOrders.get(id)![0]!,
          tabOrder: groupOrders.get(id)!
        }))
        if (split) {
          session.tabGroupLayouts![worktreeId] = {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.5,
            first: { type: 'leaf', groupId: g0 },
            second: { type: 'leaf', groupId: g1 }
          }
        }
        const activeGroup = rand() < 0.2 ? undefined : pick(groupIds)
        if (activeGroup) {
          session.activeGroupIdByWorktree![worktreeId] = activeGroup
          session.activeTabIdByWorktree![worktreeId] = groupOrders.get(activeGroup)![0]!
        }
        tabsByWorktree.set(worktreeId, tabIds)
      }

      const changes: QueuedChatTabChange[] = []
      const randomPlacement = (worktreeId: string) => {
        const roll = rand()
        if (roll < 0.55) {
          return undefined
        }
        const groups = groupsByWorktree.get(worktreeId) ?? []
        const tabs = tabsByWorktree.get(worktreeId) ?? []
        if (roll < 0.72 && groups.length > 0) {
          return { groupId: rand() < 0.8 ? pick(groups) : 'missing-group' }
        }
        if (roll < 0.88 && tabs.length > 0) {
          return { afterTabId: rand() < 0.8 ? pick(tabs) : 'missing-tab' }
        }
        return {
          ...(groups.length > 0 ? { groupId: pick(groups) } : {}),
          ...(tabs.length > 0 ? { afterTabId: pick(tabs) } : {})
        }
      }

      // Explicit tricky same-worktree sequences on every seed:
      // 1) open s then close s in the same batch
      const wtOpenClose = worktrees[0]!
      const ocSession = `oc-${seed}`
      const ocTab = structuredAgentSessionTabId(ocSession)
      changes.push(
        {
          worktreeId: wtOpenClose,
          change: { open: { sessionId: ocSession, agent: 'codex', tabId: ocTab } }
        },
        { worktreeId: wtOpenClose, change: { close: ocSession, tabId: ocTab } }
      )
      // 2) reopened-a then reopened-b for the same session
      const wtReopen = worktrees[1]!
      const reopenSession = `rr-${seed}`
      changes.push(
        {
          worktreeId: wtReopen,
          change: {
            open: {
              sessionId: reopenSession,
              agent: 'claude',
              tabId: `agent-chat-tab-v1-a-${seed}`
            }
          }
        },
        {
          worktreeId: wtReopen,
          change: {
            open: {
              sessionId: reopenSession,
              agent: 'codex',
              tabId: `agent-chat-tab-v1-b-${seed}`
            }
          }
        }
      )
      // 3) close then reopen same id (with different agent)
      if (existingChats.length > 0) {
        const target = existingChats[0]!
        changes.push(
          {
            worktreeId: target.worktreeId,
            change: { close: target.sessionId, tabId: target.tabId }
          },
          {
            worktreeId: target.worktreeId,
            change: {
              open: {
                sessionId: target.sessionId,
                agent: 'claude',
                tabId: target.tabId,
                placement: randomPlacement(target.worktreeId)
              }
            }
          }
        )
      }
      // 4) cross-workspace duplicate tab id in the same partition
      const dupTab = `agent-session:dup-${seed}`
      changes.push(
        {
          worktreeId: worktrees[0]!,
          change: { open: { sessionId: `dup-${seed}`, agent: 'codex', tabId: dupTab } }
        },
        {
          worktreeId: worktrees[3]!,
          change: { open: { sessionId: `dup-${seed}`, agent: 'codex', tabId: dupTab } }
        }
      )

      for (let op = 0; op < 60; op++) {
        const roll = rand()
        if (roll < 0.2 && existingChats.length > 0) {
          const target = pick(existingChats)
          const wrongId = rand() < 0.3
          changes.push({
            worktreeId: target.worktreeId,
            change: { close: target.sessionId, tabId: wrongId ? 'wrong-tab-id' : target.tabId }
          })
        } else if (roll < 0.32 && existingChats.length > 0) {
          const target = pick(existingChats)
          changes.push({
            worktreeId: target.worktreeId,
            change: {
              open: {
                sessionId: target.sessionId,
                agent: rand() < 0.5 ? 'codex' : 'claude',
                tabId:
                  rand() < 0.6
                    ? `agent-chat-tab-v1-rep-${seed}-${op}`
                    : structuredAgentSessionTabId(target.sessionId),
                placement: randomPlacement(target.worktreeId)
              }
            }
          })
        } else {
          const worktreeId = pick(worktrees)
          const sessionId = `s-${seed}-${op}`
          const tabId =
            rand() < 0.25
              ? `agent-chat-tab-v1-new-${seed}-${op}`
              : structuredAgentSessionTabId(sessionId)
          changes.push({
            worktreeId,
            change: {
              open: {
                sessionId,
                agent: rand() < 0.5 ? 'codex' : 'claude',
                tabId,
                placement: randomPlacement(worktreeId)
              }
            },
            ...(rand() < 0.1 ? { eligible: () => false } : {})
          })
        }
      }

      const seqStore = createMemoryPersistence(cloneSessionsMap(sessionsByHost))
      const seqOwner = {}
      const seqQueue = createChatTabLayoutQueue({
        sessionOf: (wt) => seqStore.getSession(hostByWorktree.get(wt) ?? LOCAL_EXECUTION_HOST_ID),
        hostIdOf: (wt) => hostByWorktree.get(wt) ?? LOCAL_EXECUTION_HOST_ID,
        cacheOwner: () => seqOwner,
        apply: async (command, run) => {
          const hostId = hostByWorktree.get(command.workspace) ?? LOCAL_EXECUTION_HOST_ID
          const outcome = await seqStore.persistence.applyLayoutCommand(command, [hostId], run)
          return outcome.ok
            ? { ok: true, result: outcome.result, frameSeq: 0 }
            : { ok: false, code: outcome.code, frameSeq: 0 }
        }
      })
      await seqQueue(changes)

      const batchStore = createMemoryPersistence(cloneSessionsMap(sessionsByHost))
      const batchOwner = {}
      const batchQueue = createChatTabLayoutQueue({
        sessionOf: (wt) => batchStore.getSession(hostByWorktree.get(wt) ?? LOCAL_EXECUTION_HOST_ID),
        hostIdOf: (wt) => hostByWorktree.get(wt) ?? LOCAL_EXECUTION_HOST_ID,
        cacheOwner: () => batchOwner,
        apply: async (command, run) => {
          const hostId = hostByWorktree.get(command.workspace) ?? LOCAL_EXECUTION_HOST_ID
          const outcome = await batchStore.persistence.applyLayoutCommand(command, [hostId], run)
          return outcome.ok
            ? { ok: true, result: outcome.result, frameSeq: 0 }
            : { ok: false, code: outcome.code, frameSeq: 0 }
        },
        applyBatch: async (actionable) => {
          const batches = buildPartitionChatTabBatches(actionable, {
            hostIdsForTab: (wt) => [hostByWorktree.get(wt) ?? LOCAL_EXECUTION_HOST_ID],
            tryHostIdForWorktree: (wt) => hostByWorktree.get(wt) ?? LOCAL_EXECUTION_HOST_ID
          })
          await batchStore.persistence.applyChatTabBatch(batches)
          return true
        }
      })
      await batchQueue(changes)
      expect(batchStore.durableCommits()).toBeLessThanOrEqual(1)

      for (const hostId of hostIds) {
        const expected = stripCreatedAt(seqStore.getSession(hostId))
        const actual = stripCreatedAt(batchStore.getSession(hostId))
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          diffs++
        }
      }
    }

    expect(diffs).toBe(0)
  })

  it('falls back to per-change application when applyBatch throws so one bad change cannot drop the whole batch', async () => {
    const sessions = new Map<ExecutionHostId, WorkspaceSessionState>([
      [
        LOCAL_EXECUTION_HOST_ID,
        {
          ...getDefaultWorkspaceSession(),
          unifiedTabs: {},
          tabGroups: {},
          tabGroupLayouts: {},
          activeGroupIdByWorktree: {},
          activeTabIdByWorktree: {}
        }
      ]
    ])
    const store = createMemoryPersistence(sessions)
    const cacheOwner = {}
    const badWorktree = 'repo-1::/wt/bad'
    const changes: QueuedChatTabChange[] = [
      {
        worktreeId: 'repo-1::/wt/good-1',
        change: {
          open: { sessionId: 's-good-1', agent: 'codex', tabId: 'agent-session:s-good-1' }
        }
      },
      {
        worktreeId: badWorktree,
        change: {
          open: { sessionId: 's-bad', agent: 'claude', tabId: 'agent-session:s-bad' }
        }
      },
      {
        worktreeId: 'repo-1::/wt/good-2',
        change: {
          open: { sessionId: 's-good-2', agent: 'codex', tabId: 'agent-session:s-good-2' }
        }
      }
    ]
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const queue = createChatTabLayoutQueue({
      sessionOf: () => store.getSession(LOCAL_EXECUTION_HOST_ID),
      hostIdOf: () => LOCAL_EXECUTION_HOST_ID,
      cacheOwner: () => cacheOwner,
      apply: async (command, run) => {
        if (command.workspace === badWorktree) {
          throw new Error('corrupted workspace')
        }
        const outcome = await store.persistence.applyLayoutCommand(
          command,
          [LOCAL_EXECUTION_HOST_ID],
          run
        )
        return outcome.ok
          ? { ok: true, result: outcome.result, frameSeq: 0 }
          : { ok: false, code: outcome.code, frameSeq: 0 }
      },
      applyBatch: async () => {
        throw new Error('batch threw on bad worktree')
      }
    })

    await queue(changes)

    const after = store.getSession(LOCAL_EXECUTION_HOST_ID)
    expect(after.unifiedTabs?.['repo-1::/wt/good-1']?.some((t) => t.entityId === 's-good-1')).toBe(
      true
    )
    expect(after.unifiedTabs?.['repo-1::/wt/good-2']?.some((t) => t.entityId === 's-good-2')).toBe(
      true
    )
    expect(after.unifiedTabs?.[badWorktree]).toBeUndefined()
    expect(queue.pendingOpens()).toEqual([])
    expect(store.durableCommits()).toBe(2)
    expect(warnSpy).toHaveBeenCalled()
  })

  it('preserves staged-migration repos identically to load-time invalid-layout purge', () => {
    const validIds = loadValidRepoIds([{ id: 'repo-registered' }], {
      worktreeMeta: {
        'repo-paired::/wt/p': { hostId: 'runtime:peer-1' }
      },
      workspaceSessionsByHostId: {},
      orcadMigrationStagedCatalogs: [
        {
          manifest: {
            payload: {
              repositories: [{ id: 'repo-staged' }]
            }
          }
        }
      ]
    })
    const changes = new Map<string, readonly ChatTabChange[]>([
      [
        'repo-registered::/wt/1',
        [{ open: { sessionId: 's1', agent: 'codex', tabId: 'agent-session:s1' } }]
      ],
      [
        'repo-staged::/wt/2',
        [{ open: { sessionId: 's2', agent: 'claude', tabId: 'agent-session:s2' } }]
      ],
      [
        'repo-paired::/wt/3',
        [{ open: { sessionId: 's3', agent: 'codex', tabId: 'agent-session:s3' } }]
      ],
      [
        'repo-unregistered::/wt/4',
        [{ open: { sessionId: 's4', agent: 'codex', tabId: 'agent-session:s4' } }]
      ]
    ])
    const filtered = filterRestorableStartupChatTabChanges(
      {
        getLoadValidRepoIds: () => validIds,
        getRepos: () => [],
        getRepo: () => undefined
      },
      changes
    )
    expect(filtered.map((entry) => entry.worktreeId)).toEqual([
      'repo-registered::/wt/1',
      'repo-staged::/wt/2',
      'repo-paired::/wt/3'
    ])
  })

  it('preserves split-workspace owner placement for ungrouped batched chat opens', () => {
    const worktreeId = 'repo-1::/wt/split'
    const tabWinGroup = 'grp-tab-window'
    const ownerGroup = 'grp-owner'
    const session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        [worktreeId]: [
          {
            id: 'term-0',
            ptyId: 'pty-0',
            worktreeId,
            title: 'T0',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          },
          {
            id: 'term-1',
            ptyId: 'pty-1',
            worktreeId,
            title: 'T1',
            customTitle: null,
            color: null,
            sortOrder: 1,
            createdAt: 1
          }
        ]
      },
      terminalLayoutsByTabId: {
        'term-0': {
          root: { type: 'leaf', leafId: leafId(1) },
          activeLeafId: leafId(1),
          expandedLeafId: null,
          ptyIdsByLeafId: { [leafId(1)]: 'pty-0' }
        },
        'term-1': {
          root: { type: 'leaf', leafId: leafId(2) },
          activeLeafId: leafId(2),
          expandedLeafId: null,
          ptyIdsByLeafId: { [leafId(2)]: 'pty-1' }
        }
      },
      unifiedTabs: {
        [worktreeId]: [
          {
            id: 'term-0',
            entityId: 'term-0',
            groupId: tabWinGroup,
            worktreeId,
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            contentType: 'terminal',
            label: 'T0',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          },
          {
            id: 'term-1',
            entityId: 'term-1',
            groupId: ownerGroup,
            worktreeId,
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            contentType: 'terminal',
            label: 'T1',
            customLabel: null,
            color: null,
            sortOrder: 1,
            createdAt: 1
          }
        ]
      },
      tabGroups: {
        [worktreeId]: [
          { id: tabWinGroup, worktreeId, activeTabId: 'term-0', tabOrder: ['term-0'] },
          { id: ownerGroup, worktreeId, activeTabId: 'term-1', tabOrder: ['term-1'] }
        ]
      },
      tabGroupLayouts: {
        [worktreeId]: {
          type: 'split',
          direction: 'horizontal',
          ratio: 0.5,
          first: { type: 'leaf', groupId: tabWinGroup },
          second: { type: 'leaf', groupId: ownerGroup }
        }
      },
      activeGroupIdByWorktree: {},
      activeTabIdByWorktree: {}
    }

    const loaded = loadWorkspaceLayoutWithoutReport(
      LOCAL_EXECUTION_HOST_ID,
      session,
      nameBasedLoadContext()
    )
    const ownerVisibility = layoutGroupsVisibility(
      loaded.layout.workspaces[worktreeId]!,
      new Set([ownerGroup])
    )
    const batches = buildPartitionChatTabBatches(
      [
        {
          worktreeId,
          change: { open: { sessionId: 's-owner', agent: 'codex', tabId: 'agent-session:s-owner' } }
        }
      ],
      {
        hostIdsForTab: () => [LOCAL_EXECUTION_HOST_ID],
        tryHostIdForWorktree: () => LOCAL_EXECUTION_HOST_ID,
        ownerPlacementVisibilityFor: (command) =>
          command.type === 'openAgentSessionTab' && !command.groupId && !command.afterTabId
            ? ownerVisibility
            : undefined
      }
    )
    const applied = applyChatTabBatchToSession(
      LOCAL_EXECUTION_HOST_ID,
      structuredClone(session),
      batches[0]!.steps
    )
    const placedTab = applied.session?.unifiedTabs?.[worktreeId]?.find(
      (tab) => tab.entityId === 's-owner'
    )
    expect(placedTab?.groupId).toBe(ownerGroup)
  })
})
