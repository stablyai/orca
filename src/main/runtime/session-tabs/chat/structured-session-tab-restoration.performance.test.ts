// Perf & correctness contract (multiwindow Finding 2 startup storm):
// Under ORCA_LAYOUT_OWNER_IS_MAIN=true, restoreStructuredAgentSessionTabsOnce previously awaited
// changeWindowlessChatTabs per worktree, issuing 1,531+ separate apply_layout durable mutations and
// gigabytes of profile-state writes on a 3,925-worktree / 8-partition profile.
// Startup restoration must coalesce all actionable changes into one durable layout commit with
// identical end state, skip resurrecting unregistered-repo / deleted-folder workspaces, and perform
// zero durable commits on a subsequent idempotent launch.

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { initOrcaProfilePaths } from '../../../orca-profiles/profile-storage-paths'
import {
  closeTestStores,
  createStore,
  testState
} from '../../../persistence/persistence-test-harness'
import { dropInvalidWorkspaceLayoutsAtLoad } from '../../../persistence/restoring-sessions/invalid-workspace-layout-purge'
import { LayoutCommandPersistence } from '../../../persistence/terminal-topology/layout-command-persistence'
import {
  applyChatTabBatchToSession,
  type BatchedChatTabStep
} from '../../../persistence/terminal-topology/pane-admission/chat-tab-batch-admission'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeService } from '../../orca-runtime'
import { chatTabLayoutCommand, type ChatTabChange } from './agent-session-tab-layout'
import {
  createChatTabLayoutQueue,
  type QueuedChatTabChange
} from './agent-session-tab-layout-queue'
import { savedSessionId } from '../../agent-session/lifecycle/saved-structured-agent-session-restoration'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const TOTAL_WORKTREES = 3925
const TOTAL_REPOS = 366
const REMOTE_PARTITIONS = 7
const ACTIONABLE_CHANGES = 1531
const RETIRED_CLOSES = 180
const REOPENED_REPLACEMENTS = 40
const ALREADY_SAVED_CHATS = 400

const leafId = (n: number): string =>
  `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`

function stripCreatedAt(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (field, item) => (field === 'createdAt' ? 0 : item)))
}

function buildMultiPartitionProfile(spec: {
  totalWorktrees: number
  totalRepos: number
  remotePartitions: number
  actionableChanges: number
  retiredCloses: number
  reopenedReplacements: number
  alreadySavedChats: number
}): {
  hostIds: ExecutionHostId[]
  repos: Repo[]
  sessionsByHost: Map<ExecutionHostId, WorkspaceSessionState>
  hostByWorktree: Map<string, ExecutionHostId>
  changes: QueuedChatTabChange[]
} {
  const hostIds: ExecutionHostId[] = [
    LOCAL_EXECUTION_HOST_ID,
    ...Array.from({ length: spec.remotePartitions }, (_, i) =>
      toSshExecutionHostId(`remote-${i + 1}`)
    )
  ]
  const localRepoQuota = Math.max(1, Math.floor(spec.totalRepos * 0.6))
  const repos: Repo[] = Array.from({ length: spec.totalRepos }, (_, i) => {
    const hostIndex = i < localRepoQuota ? 0 : 1 + ((i - localRepoQuota) % spec.remotePartitions)
    const connectionId = hostIndex === 0 ? null : `remote-${hostIndex}`
    return {
      id: `repo-${i}`,
      path: `/fleet/repo-${i}`,
      displayName: `repo-${i}`,
      badgeColor: '',
      addedAt: 1,
      ...(connectionId ? { connectionId } : {})
    }
  })
  const sessionsByHost = new Map<ExecutionHostId, WorkspaceSessionState>()
  for (const hostId of hostIds) {
    sessionsByHost.set(hostId, {
      ...getDefaultWorkspaceSession(),
      unifiedTabs: {},
      tabGroups: {},
      tabGroupLayouts: {},
      activeGroupIdByWorktree: {},
      activeTabIdByWorktree: {}
    })
  }
  const hostByWorktree = new Map<string, ExecutionHostId>()
  const worktreesByHost = new Map<ExecutionHostId, string[]>(hostIds.map((id) => [id, []]))

  for (let n = 0; n < spec.totalWorktrees; n++) {
    const repo = repos[n % spec.totalRepos]!
    const hostId: ExecutionHostId = repo.connectionId
      ? toSshExecutionHostId(repo.connectionId)
      : LOCAL_EXECUTION_HOST_ID
    const worktreeId = `${repo.id}::/fleet/${repo.id}/wt-${n}`
    hostByWorktree.set(worktreeId, hostId)
    worktreesByHost.get(hostId)!.push(worktreeId)
    const session = sessionsByHost.get(hostId)!
    const termId = `term-${n}`
    const groupId = `grp-${n}`
    const leaf = leafId(n)
    session.tabsByWorktree[worktreeId] = [
      {
        id: termId,
        ptyId: `pty-${n}`,
        worktreeId,
        title: `Terminal ${n}`,
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.terminalLayoutsByTabId[termId] = {
      root: { type: 'leaf', leafId: leaf },
      activeLeafId: leaf,
      expandedLeafId: null,
      ptyIdsByLeafId: { [leaf]: `pty-${n}` }
    }
    const tabOrder = [termId]
    const unified: Tab[] = [
      {
        id: termId,
        entityId: termId,
        groupId,
        worktreeId,
        executionHostId: hostId,
        contentType: 'terminal',
        label: `Terminal ${n}`,
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.unifiedTabs![worktreeId] = unified
    session.tabGroups![worktreeId] = [{ id: groupId, worktreeId, activeTabId: termId, tabOrder }]
    session.activeGroupIdByWorktree![worktreeId] = groupId
    session.activeTabIdByWorktree![worktreeId] = termId
  }

  const localWorktrees = worktreesByHost.get(LOCAL_EXECUTION_HOST_ID)!
  const localSession = sessionsByHost.get(LOCAL_EXECUTION_HOST_ID)!
  const changes: QueuedChatTabChange[] = []

  // Seed already-saved chats (must be no-ops on startup).
  for (let i = 0; i < spec.alreadySavedChats; i++) {
    const worktreeId = localWorktrees[i]!
    const sessionId = `saved-${i}`
    const tabId = structuredAgentSessionTabId(sessionId)
    const groupId = localSession.tabGroups![worktreeId]![0]!.id
    localSession.unifiedTabs![worktreeId]!.push({
      id: tabId,
      entityId: sessionId,
      groupId,
      worktreeId,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      contentType: 'agent-session',
      agentSessionAgent: 'codex',
      label: `Saved ${i}`,
      customLabel: null,
      color: null,
      sortOrder: 1,
      createdAt: 2
    })
    localSession.tabGroups![worktreeId]![0]!.tabOrder.push(tabId)
    changes.push({
      worktreeId,
      change: { open: { sessionId, agent: 'codex', tabId } }
    })
  }

  // Seed retired saved chats to close.
  for (let i = 0; i < spec.retiredCloses; i++) {
    const worktreeId = localWorktrees[spec.alreadySavedChats + i]!
    const sessionId = `retired-${i}`
    const tabId = structuredAgentSessionTabId(sessionId)
    const groupId = localSession.tabGroups![worktreeId]![0]!.id
    localSession.unifiedTabs![worktreeId]!.push({
      id: tabId,
      entityId: sessionId,
      groupId,
      worktreeId,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      contentType: 'agent-session',
      agentSessionAgent: 'claude',
      label: `Retired ${i}`,
      customLabel: null,
      color: null,
      sortOrder: 1,
      createdAt: 2
    })
    localSession.tabGroups![worktreeId]![0]!.tabOrder.push(tabId)
    changes.push({
      worktreeId,
      change: { close: sessionId, tabId }
    })
  }

  // Seed reopened chat tabs requiring 2-step close + open replacement.
  for (let i = 0; i < spec.reopenedReplacements; i++) {
    const worktreeId = localWorktrees[spec.alreadySavedChats + spec.retiredCloses + i]!
    const sessionId = `reopened-${i}`
    const oldTabId = `agent-chat-tab-v1-old-${i}`
    const newTabId = `agent-chat-tab-v1-new-${i}`
    const groupId = localSession.tabGroups![worktreeId]![0]!.id
    localSession.unifiedTabs![worktreeId]!.push({
      id: oldTabId,
      entityId: sessionId,
      groupId,
      worktreeId,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      contentType: 'agent-session',
      agentSessionAgent: 'claude',
      label: `Reopened ${i}`,
      customLabel: null,
      color: null,
      sortOrder: 1,
      createdAt: 2
    })
    localSession.tabGroups![worktreeId]![0]!.tabOrder.push(oldTabId)
    changes.push({
      worktreeId,
      change: { open: { sessionId, agent: 'claude', tabId: newTabId } }
    })
  }

  // Seed missing visible chats across local + remote partitions.
  const remainingOpens = spec.actionableChanges - spec.retiredCloses - spec.reopenedReplacements
  const allWorktrees = [...hostByWorktree.keys()]
  const cursor = spec.alreadySavedChats + spec.retiredCloses + spec.reopenedReplacements
  for (let i = 0; i < remainingOpens; i++) {
    const worktreeId = allWorktrees[(cursor + i) % allWorktrees.length]!
    const sessionId = `missing-${i}`
    const tabId = structuredAgentSessionTabId(sessionId)
    changes.push({
      worktreeId,
      change: { open: { sessionId, agent: i % 2 === 0 ? 'codex' : 'claude', tabId } }
    })
  }

  return { hostIds, repos, sessionsByHost, hostByWorktree, changes }
}

function makeStepsByHost(
  changes: readonly QueuedChatTabChange[],
  hostByWorktree: ReadonlyMap<string, ExecutionHostId>
) {
  const byHost = new Map<ExecutionHostId, BatchedChatTabStep[]>()
  for (const queued of changes) {
    const hostId = hostByWorktree.get(queued.worktreeId) ?? LOCAL_EXECUTION_HOST_ID
    const { worktreeId, change, eligible } = queued
    const step: BatchedChatTabStep = {
      worktreeId,
      initialIds: {
        workspace: worktreeId,
        tabIds: 'open' in change ? [change.open.tabId] : [change.tabId],
        leafIds: []
      },
      nextCommand: (workspace, activeGroupId) =>
        eligible && !eligible()
          ? null
          : chatTabLayoutCommand(workspace, activeGroupId, worktreeId, change),
      admitClose: (session, command) => {
        const tab = session.unifiedTabs?.[worktreeId]?.find(
          (candidate) => candidate.id === command.tabIds[0]
        )
        const sessionId = 'open' in change ? change.open.sessionId : change.close
        return !!tab && savedSessionId(tab) === sessionId
      },
      reopenAfterClose: 'open' in change
    }
    const list = byHost.get(hostId) ?? []
    list.push(step)
    byHost.set(hostId, list)
  }
  return [...byHost].map(([hostId, steps]) => ({ hostId, steps }))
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
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tracks dirty domain names written during the in-memory benchmark.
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
    durableCommits: () => durableCommits,
    resetCommits: () => {
      durableCommits = 0
    }
  }
}

describe('startup structured chat-tab restoration batching and idempotency', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-startup-chat-batch-'))
    testState.dir = root
  })

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await closeTestStores()
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })

  it('coalesces 1,531 startup changes on a 3,925-worktree / 8-partition profile into 1 durable commit and 0 commits on repeat launch', async () => {
    const profile = buildMultiPartitionProfile({
      totalWorktrees: TOTAL_WORKTREES,
      totalRepos: TOTAL_REPOS,
      remotePartitions: REMOTE_PARTITIONS,
      actionableChanges: ACTIONABLE_CHANGES,
      retiredCloses: RETIRED_CLOSES,
      reopenedReplacements: REOPENED_REPLACEMENTS,
      alreadySavedChats: ALREADY_SAVED_CHATS
    })
    const store = createMemoryPersistence(profile.sessionsByHost)
    const cacheOwner = {}
    const queue = createChatTabLayoutQueue({
      sessionOf: (worktreeId) =>
        store.getSession(profile.hostByWorktree.get(worktreeId) ?? LOCAL_EXECUTION_HOST_ID),
      hostIdOf: (worktreeId) => profile.hostByWorktree.get(worktreeId) ?? LOCAL_EXECUTION_HOST_ID,
      cacheOwner: () => cacheOwner,
      apply: async (command, run) => {
        const hostId = profile.hostByWorktree.get(command.workspace) ?? LOCAL_EXECUTION_HOST_ID
        const outcome = await store.persistence.applyLayoutCommand(command, [hostId], run)
        return outcome.ok
          ? { ok: true, result: outcome.result, frameSeq: 0 }
          : { ok: false, code: outcome.code, frameSeq: 0 }
      },
      applyBatch: async (actionable) => {
        await store.persistence.applyChatTabBatch(
          makeStepsByHost(actionable, profile.hostByWorktree)
        )
        return true
      }
    })

    await queue(profile.changes)
    // All 1,531 actionable changes (including 40 2-step reopened replacements) across 8 partitions commit once.
    expect(store.durableCommits()).toBe(1)

    // Verify opens, retired closes, and reopened replacements landed across partitions.
    const localAfter = store.getSession(LOCAL_EXECUTION_HOST_ID)
    for (const queued of profile.changes) {
      const hostId = profile.hostByWorktree.get(queued.worktreeId) ?? LOCAL_EXECUTION_HOST_ID
      const tabs = store.getSession(hostId).unifiedTabs?.[queued.worktreeId] ?? []
      if ('open' in queued.change) {
        const { sessionId, tabId } = queued.change.open
        expect(
          tabs.some(
            (tab) =>
              tab.contentType === 'agent-session' && tab.entityId === sessionId && tab.id === tabId
          )
        ).toBe(true)
      } else {
        const closedTabId = queued.change.tabId
        expect(tabs.some((tab) => tab.id === closedTabId)).toBe(false)
      }
    }
    expect(Object.keys(localAfter.unifiedTabs ?? {}).length).toBeGreaterThan(2000)

    // Repeat launch with identical startup inputs performs zero durable commits.
    store.resetCommits()
    await queue(profile.changes)
    expect(store.durableCommits()).toBe(0)
  })

  it('produces identical end state to sequential applyLayoutCommand across all 8 host partitions (opens, closes, reopened replacements)', async () => {
    const profile = buildMultiPartitionProfile({
      totalWorktrees: 160,
      totalRepos: 24,
      remotePartitions: REMOTE_PARTITIONS,
      actionableChanges: 80,
      retiredCloses: 12,
      reopenedReplacements: 8,
      alreadySavedChats: 20
    })

    const seqStore = createMemoryPersistence(cloneSessionsMap(profile.sessionsByHost))
    const seqOwner = {}
    const seqQueue = createChatTabLayoutQueue({
      sessionOf: (worktreeId) =>
        seqStore.getSession(profile.hostByWorktree.get(worktreeId) ?? LOCAL_EXECUTION_HOST_ID),
      hostIdOf: (worktreeId) => profile.hostByWorktree.get(worktreeId) ?? LOCAL_EXECUTION_HOST_ID,
      cacheOwner: () => seqOwner,
      apply: async (command, run) => {
        const hostId = profile.hostByWorktree.get(command.workspace) ?? LOCAL_EXECUTION_HOST_ID
        const outcome = await seqStore.persistence.applyLayoutCommand(command, [hostId], run)
        return outcome.ok
          ? { ok: true, result: outcome.result, frameSeq: 0 }
          : { ok: false, code: outcome.code, frameSeq: 0 }
      }
    })
    await seqQueue(profile.changes)
    expect(seqStore.durableCommits()).toBe(88)

    const batchStore = createMemoryPersistence(cloneSessionsMap(profile.sessionsByHost))
    const batchOwner = {}
    const batchQueue = createChatTabLayoutQueue({
      sessionOf: (worktreeId) =>
        batchStore.getSession(profile.hostByWorktree.get(worktreeId) ?? LOCAL_EXECUTION_HOST_ID),
      hostIdOf: (worktreeId) => profile.hostByWorktree.get(worktreeId) ?? LOCAL_EXECUTION_HOST_ID,
      cacheOwner: () => batchOwner,
      apply: async (command, run) => {
        const hostId = profile.hostByWorktree.get(command.workspace) ?? LOCAL_EXECUTION_HOST_ID
        const outcome = await batchStore.persistence.applyLayoutCommand(command, [hostId], run)
        return outcome.ok
          ? { ok: true, result: outcome.result, frameSeq: 0 }
          : { ok: false, code: outcome.code, frameSeq: 0 }
      },
      applyBatch: async (actionable) => {
        await batchStore.persistence.applyChatTabBatch(
          makeStepsByHost(actionable, profile.hostByWorktree)
        )
        return true
      }
    })
    await batchQueue(profile.changes)
    expect(batchStore.durableCommits()).toBe(1)

    for (const hostId of profile.hostIds) {
      expect(stripCreatedAt(batchStore.getSession(hostId))).toEqual(
        stripCreatedAt(seqStore.getSession(hostId))
      )
    }
  })

  it('handles same-worktree multi-changes and cross-workspace duplicate tabId collisions identically to sequential applyCommandToSession', () => {
    const base: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      unifiedTabs: {},
      tabGroups: {},
      tabGroupLayouts: {},
      activeGroupIdByWorktree: {},
      activeTabIdByWorktree: {}
    }
    const wsA = 'repo-1::/wt/a'
    const wsB = 'repo-1::/wt/b'
    const changes: { worktreeId: string; change: ChatTabChange }[] = [
      {
        worktreeId: wsA,
        change: { open: { sessionId: 's1', agent: 'codex', tabId: 'agent-session:s1' } }
      },
      {
        worktreeId: wsA,
        change: { open: { sessionId: 's2', agent: 'claude', tabId: 'agent-session:s2' } }
      },
      // Duplicate tabId across different workspace in the same batch must refuse tab_exists.
      {
        worktreeId: wsB,
        change: { open: { sessionId: 's1', agent: 'codex', tabId: 'agent-session:s1' } }
      },
      {
        worktreeId: wsB,
        change: { open: { sessionId: 's3', agent: 'codex', tabId: 'agent-session:s3' } }
      },
      // Close s1 in wsA, then open s1 in wsB in the same batch.
      { worktreeId: wsA, change: { close: 's1', tabId: 'agent-session:s1' } },
      {
        worktreeId: wsB,
        change: { open: { sessionId: 's1', agent: 'codex', tabId: 'agent-session:s1' } }
      }
    ]

    let seqSession = structuredClone(base)
    const seqRefusals: string[] = []
    for (const { worktreeId, change } of changes) {
      const command = chatTabLayoutCommand(
        seqSession.unifiedTabs?.[worktreeId]
          ? {
              worktreeId,
              tabs: seqSession.unifiedTabs[worktreeId]!.map((tab) => ({
                id: tab.id,
                entityId: tab.entityId,
                kind: 'agent-session' as const,
                createdAt: tab.createdAt,
                customTitle: null,
                color: null
              })),
              groups: (seqSession.tabGroups?.[worktreeId] ?? []).map((group) => ({
                id: group.id,
                tabOrder: group.tabOrder
              }))
            }
          : undefined,
        seqSession.activeGroupIdByWorktree?.[worktreeId],
        worktreeId,
        change
      )
      if (!command) {
        continue
      }
      const applied = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, seqSession, command)
      if (!applied.value.ok) {
        seqRefusals.push(`${worktreeId}:${applied.value.code}`)
      } else if (applied.session) {
        seqSession = applied.session
      }
    }

    const batchSteps: BatchedChatTabStep[] = changes.map(({ worktreeId, change }) => ({
      worktreeId,
      initialIds: {
        workspace: worktreeId,
        tabIds: 'open' in change ? [change.open.tabId] : [change.tabId],
        leafIds: []
      },
      nextCommand: (workspace, activeGroupId) =>
        chatTabLayoutCommand(workspace, activeGroupId, worktreeId, change),
      reopenAfterClose: 'open' in change
    }))
    const batched = applyChatTabBatchToSession(
      LOCAL_EXECUTION_HOST_ID,
      structuredClone(base),
      batchSteps
    )

    expect(batched.value.map((r) => `${r.worktreeId}:${r.code}`)).toEqual(seqRefusals)
    expect(batched.value).toEqual([
      { worktreeId: wsB, type: 'openAgentSessionTab', code: 'tab_exists' }
    ])
    expect(stripCreatedAt(batched.session)).toEqual(stripCreatedAt(seqSession))
  })

  it('batches restoreStructuredAgentSessionTabsOnce on real Store + OrcaRuntimeService and stops resurrecting unregistered repos or deleted folders', async () => {
    initOrcaProfilePaths()
    const store = createStore()
    const repoId = 'repo-valid'
    store.addRepo({
      id: repoId,
      path: join(root, repoId),
      displayName: repoId,
      badgeColor: '',
      addedAt: 1
    })
    const group = store.createProjectGroup({
      name: 'Folders',
      parentPath: root,
      connectionId: null,
      parentGroupId: null,
      createdFrom: 'manual'
    })
    const validFolder = store.createFolderWorkspace({
      projectGroupId: group.id,
      folderPath: root,
      name: 'Valid Folder'
    })
    const validFolderKey = folderWorkspaceKey(validFolder.id)
    const goneFolderKey = folderWorkspaceKey('folder-deleted-999')
    const validWorktrees = Array.from(
      { length: 25 },
      (_, i) => `${repoId}::${join(root, `wt-${i}`)}`
    )
    const unregisteredWorktrees = Array.from(
      { length: 15 },
      (_, i) => `repo-removed-${i}::${join(root, `gone-${i}`)}`
    )

    const visibleSessions = [
      ...validWorktrees.map((workspaceId, i) => ({
        sessionId: `valid-chat-${i}`,
        workspaceId,
        agent: 'codex' as const
      })),
      { sessionId: 'valid-folder-chat', workspaceId: validFolderKey, agent: 'claude' as const },
      ...unregisteredWorktrees.map((workspaceId, i) => ({
        sessionId: `unregistered-chat-${i}`,
        workspaceId,
        agent: 'codex' as const
      })),
      { sessionId: 'gone-folder-chat', workspaceId: goneFolderKey, agent: 'claude' as const }
    ]
    const visibleById = new Map(visibleSessions.map((session) => [session.sessionId, session]))

    const testHost = {
      getPersistedVisibleSessionTabIndex: () => ({
        present: true,
        sessionIds: visibleSessions.map((s) => s.sessionId)
      }),
      seedSessionTabs: async () => {},
      listSessionTabs: () => visibleSessions,
      isSessionTabVisible: (id: string) => visibleById.has(id),
      getSessionTabId: (id: string) =>
        visibleById.has(id) ? structuredAgentSessionTabId(id) : null,
      deps: {
        logger: { warn: vi.fn() },
        store: {
          isSessionTabRetired: (id: string) => !visibleById.has(id),
          isSessionUnreadable: () => false,
          getConversation: (id: string) => {
            const found = visibleById.get(id)
            return found
              ? {
                  sessionId: found.sessionId,
                  provider: found.agent,
                  location: {
                    executionHostId: LOCAL_EXECUTION_HOST_ID,
                    workspaceId: found.workspaceId
                  }
                }
              : null
          }
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host surface read by restoreStructuredAgentSessionTabsOnce.
    setStructuredAgentSessionHost(testHost as never)

    const durableSpy = vi.spyOn(store, 'runDurableMutation')
    const runtime = new OrcaRuntimeService(store)
    vi.spyOn(runtime, 'prepareStructuredAgentSessionStartupRestoration').mockResolvedValue(
      undefined
    )

    // First launch: all 26 valid missing chats (25 worktrees + 1 valid folder) commit in 1 durable mutation.
    await runtime.restoreStructuredAgentSessionTabs()
    expect(durableSpy).toHaveBeenCalledTimes(1)

    const afterFirst = store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
    for (let i = 0; i < validWorktrees.length; i++) {
      expect(
        afterFirst.unifiedTabs?.[validWorktrees[i]!]?.some(
          (tab) => tab.contentType === 'agent-session' && tab.entityId === `valid-chat-${i}`
        )
      ).toBe(true)
    }
    expect(
      afterFirst.unifiedTabs?.[validFolderKey]?.some(
        (tab) => tab.contentType === 'agent-session' && tab.entityId === 'valid-folder-chat'
      )
    ).toBe(true)
    // Unregistered repo worktrees and deleted folders were NOT resurrected into workspaceSession.
    for (const gone of [...unregisteredWorktrees, goneFolderKey]) {
      expect(afterFirst.unifiedTabs?.[gone]).toBeUndefined()
    }

    // Simulate store-load invalid layout purge + second launch: 0 durable mutations!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reading store state snapshot for load-time purge check.
    dropInvalidWorkspaceLayoutsAtLoad(store, {
      worktreeMeta: store.getAllWorktreeMeta(),
      workspaceSessionsByHostId: {}
    } as never)
    durableSpy.mockClear()

    const runtime2 = new OrcaRuntimeService(store)
    vi.spyOn(runtime2, 'prepareStructuredAgentSessionStartupRestoration').mockResolvedValue(
      undefined
    )
    await runtime2.restoreStructuredAgentSessionTabs()
    expect(durableSpy).toHaveBeenCalledTimes(0)
  })
})
