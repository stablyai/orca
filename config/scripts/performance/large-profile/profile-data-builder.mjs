// Pure data builders for synthetic large-profile workspaceSession, remote partitions, and snapshots.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export function deterministicUuid(seed) {
  const hex = crypto.createHash('sha256').update(seed).digest('hex').slice(0, 32)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export function buildWorkspaceSessionPartition({
  hostId,
  worktrees,
  now,
  includeScrollbackPadding,
  includeBrowserHistory
}) {
  const tabsByWorktree = {}
  const terminalLayoutsByTabId = {}
  const unifiedTabs = {}
  const tabGroups = {}
  const tabGroupLayouts = {}
  const activeGroupIdByWorktree = {}
  const activeTabIdByWorktree = {}
  const activeTabTypeByWorktree = {}
  const lastVisitedAtByWorktreeId = {}
  const defaultTerminalTabsAppliedByWorktreeId = {}
  const terminalPtyIncarnationsByPaneKey = {}
  const sleepingAgentSessionsByPaneKey = {}
  const localOnlyScrollbackByTabId = {}
  const openFilesByWorktree = {}
  const activeFileIdByWorktree = {}
  const browserTabsByWorktree = {}
  const browserPagesByWorkspace = {}
  const activeBrowserTabIdByWorktree = {}

  const scrollbackChunk = includeScrollbackPadding
    ? '2026-12-07T10:00:00Z [agent] compiling workspace layout modules and running checks...\r\n'.repeat(
        260
      )
    : ''

  for (let i = 0; i < worktrees.length; i += 1) {
    const wt = worktrees[i]
    const wtId = wt.id
    const ts = now - i * 45_000
    const groupId = deterministicUuid(`grp:${hostId}:${wtId}`)
    const termTabCount = i % 5 === 0 ? 3 : i % 2 === 0 ? 2 : 1
    const hasChatTab = i % 3 !== 2
    const hasEditorTab = i % 4 === 0
    const hasBrowserTab = i % 10 === 0

    const termTabs = []
    const uTabs = []
    const tabOrder = []

    for (let t = 0; t < termTabCount; t += 1) {
      const tabId = deterministicUuid(`tab:${hostId}:${wtId}:t${t}`)
      const leaf1 = deterministicUuid(`leaf:${tabId}:1`)
      const isSplit = t === 0 && i % 4 === 0
      const leaf2 = isSplit ? deterministicUuid(`leaf:${tabId}:2`) : null

      termTabs.push({
        id: tabId,
        ptyId: null,
        worktreeId: wtId,
        title: t === 0 ? `Terminal 1 — ${wt.branch}` : `Terminal ${t + 1}`,
        defaultTitle: `Terminal ${t + 1}`,
        generatedTitle: t === 0 && i % 3 === 0 ? `Fix ${wt.branch} performance` : null,
        customTitle: null,
        color: null,
        viewMode: 'terminal',
        sortOrder: t,
        createdAt: ts + t * 1_000
      })

      terminalLayoutsByTabId[tabId] = isSplit
        ? {
            root: {
              type: 'split',
              direction: 'vertical',
              ratio: 0.5,
              first: { type: 'leaf', leafId: leaf1 },
              second: { type: 'leaf', leafId: leaf2 }
            },
            activeLeafId: leaf1,
            expandedLeafId: null,
            titlesByLeafId: {
              [leaf1]: `zsh — ${wt.branch}`,
              [leaf2]: `claude — ${wt.branch}`
            },
            lastGridsByLeafId: {
              [leaf1]: { cols: 120, rows: 36 },
              [leaf2]: { cols: 120, rows: 36 }
            }
          }
        : {
            root: { type: 'leaf', leafId: leaf1 },
            activeLeafId: leaf1,
            expandedLeafId: null,
            titlesByLeafId: { [leaf1]: `zsh — ${wt.branch}` },
            lastGridsByLeafId: { [leaf1]: { cols: 140, rows: 40 } }
          }

      const paneKey = `${tabId}:${leaf1}`
      terminalPtyIncarnationsByPaneKey[paneKey] = deterministicUuid(`inc:${paneKey}`)

      if (t === 0 && i % 7 === 0) {
        sleepingAgentSessionsByPaneKey[paneKey] = {
          paneKey,
          tabId,
          worktreeId: wtId,
          agent: i % 2 === 0 ? 'claude' : 'codex',
          providerSession: {
            key: 'session_id',
            id: deterministicUuid(`sleep:${paneKey}`),
            cwd: wt.path
          },
          prompt: `work on ${wt.branch}`,
          state: 'done',
          capturedAt: ts,
          updatedAt: ts
        }
      }

      if (includeScrollbackPadding && t === 0 && i < 240) {
        localOnlyScrollbackByTabId[tabId] = { [leaf1]: scrollbackChunk }
      }

      uTabs.push({
        id: tabId,
        entityId: tabId,
        groupId,
        worktreeId: wtId,
        ...(hostId !== 'local' ? { executionHostId: hostId } : {}),
        contentType: 'terminal',
        label: termTabs[t].title,
        generatedLabel: termTabs[t].generatedTitle,
        customLabel: null,
        color: null,
        sortOrder: uTabs.length,
        createdAt: ts + t * 1_000,
        lastFocusedAt: ts + t * 1_000
      })
      tabOrder.push(tabId)
    }

    if (hasChatTab) {
      const chatTabId = deterministicUuid(`chat:${hostId}:${wtId}`)
      uTabs.push({
        id: chatTabId,
        entityId: chatTabId,
        groupId,
        worktreeId: wtId,
        ...(hostId !== 'local' ? { executionHostId: hostId } : {}),
        contentType: 'agent-session',
        agentSessionAgent: i % 2 === 0 ? 'claude' : 'codex',
        viewMode: 'chat',
        label: `Agent chat — ${wt.branch}`,
        customLabel: null,
        color: null,
        sortOrder: uTabs.length,
        createdAt: ts + 5_000,
        lastFocusedAt: ts + 5_000
      })
      tabOrder.push(chatTabId)
    }

    if (hasEditorTab) {
      const filePath = path.join(wt.path, 'src', 'index.ts')
      openFilesByWorktree[wtId] = [
        {
          filePath,
          relativePath: 'src/index.ts',
          worktreeId: wtId,
          language: 'typescript'
        }
      ]
      activeFileIdByWorktree[wtId] = filePath
      uTabs.push({
        id: filePath,
        entityId: filePath,
        groupId,
        worktreeId: wtId,
        ...(hostId !== 'local' ? { executionHostId: hostId } : {}),
        contentType: 'editor',
        label: 'index.ts',
        customLabel: null,
        color: null,
        sortOrder: uTabs.length,
        createdAt: ts + 6_000
      })
      tabOrder.push(filePath)
    }

    if (hasBrowserTab) {
      const bwId = deterministicUuid(`bw:${hostId}:${wtId}`)
      const pageId = deterministicUuid(`bp:${hostId}:${wtId}`)
      browserTabsByWorktree[wtId] = [
        {
          id: bwId,
          worktreeId: wtId,
          title: 'Preview',
          activePageId: pageId,
          createdAt: ts + 7_000
        }
      ]
      browserPagesByWorkspace[bwId] = [
        {
          id: pageId,
          workspaceId: bwId,
          url: `http://localhost:3000/${wt.branch}`,
          title: `Preview ${wt.branch}`,
          createdAt: ts + 7_000
        }
      ]
      activeBrowserTabIdByWorktree[wtId] = bwId
      uTabs.push({
        id: bwId,
        entityId: bwId,
        groupId,
        worktreeId: wtId,
        ...(hostId !== 'local' ? { executionHostId: hostId } : {}),
        contentType: 'browser',
        label: 'Preview',
        customLabel: null,
        color: null,
        sortOrder: uTabs.length,
        createdAt: ts + 7_000
      })
      tabOrder.push(bwId)
    }

    tabsByWorktree[wtId] = termTabs
    unifiedTabs[wtId] = uTabs
    tabGroups[wtId] = [
      {
        id: groupId,
        worktreeId: wtId,
        activeTabId: tabOrder[0] ?? null,
        tabOrder,
        recentTabIds: tabOrder.slice(-3)
      }
    ]
    tabGroupLayouts[wtId] = { type: 'leaf', groupId }
    activeGroupIdByWorktree[wtId] = groupId
    activeTabIdByWorktree[wtId] = termTabs[0]?.id ?? null
    activeTabTypeByWorktree[wtId] = 'terminal'
    lastVisitedAtByWorktreeId[wtId] = ts
    defaultTerminalTabsAppliedByWorktreeId[wtId] = true
  }

  const first = worktrees[0]
  return {
    activeRepoId: first?.repoId ?? null,
    activeWorktreeId: first?.id ?? null,
    activeWorkspaceKey: first?.id ?? null,
    activeWorkspaceExecutionHostId: hostId,
    activeTabId: first ? (tabsByWorktree[first.id]?.[0]?.id ?? null) : null,
    tabsByWorktree,
    terminalLayoutsByTabId,
    ...(Object.keys(localOnlyScrollbackByTabId).length > 0 ? { localOnlyScrollbackByTabId } : {}),
    openFilesByWorktree,
    activeFileIdByWorktree,
    browserTabsByWorktree,
    browserPagesByWorkspace,
    activeBrowserTabIdByWorktree,
    activeTabTypeByWorktree,
    activeTabIdByWorktree,
    unifiedTabs,
    tabGroups,
    tabGroupLayouts,
    activeGroupIdByWorktree,
    lastVisitedAtByWorktreeId,
    defaultTerminalTabsAppliedByWorktreeId,
    terminalPtyIncarnationsByPaneKey,
    sleepingAgentSessionsByPaneKey,
    ...(includeBrowserHistory
      ? {
          browserUrlHistory: Array.from({ length: 120 }, (_, idx) => ({
            url: `https://example.invalid/pr/${idx + 1}`,
            title: `Pull Request #${idx + 1}`,
            lastVisitedAt: now - idx * 60_000,
            visitCount: (idx % 7) + 1
          }))
        }
      : {})
  }
}

export function buildRemoteLayoutSnapshots(remotePartitions, now) {
  const snapshots = {}
  const envCount = Math.min(2, Math.max(1, remotePartitions.length))
  const workspacesPerEnv = 360
  for (let e = 0; e < envCount; e += 1) {
    const envId = `remote-env-${e + 1}`
    const workspaces = {}
    for (let w = 0; w < workspacesPerEnv; w += 1) {
      const repoId = deterministicUuid(`rls-repo:${envId}:${w % 30}`)
      const wtPath = `/srv/workspaces/${envId}/repo-${w % 30}/wt-${String(w).padStart(4, '0')}`
      const wtId = `${repoId}::${wtPath}`
      const tabs = Array.from({ length: 4 }, (_, t) => {
        const tabId = deterministicUuid(`rls-tab:${wtId}:${t}`)
        const leafId = deterministicUuid(`rls-leaf:${tabId}`)
        return {
          id: tabId,
          type: t % 2 === 0 ? 'terminal' : 'agent-session',
          title: `Remote ${t === 0 ? 'shell' : 'agent'} ${w}-${t} (${envId})`,
          groupId: deterministicUuid(`rls-grp:${wtId}`),
          sortOrder: t,
          activeLeafId: leafId,
          panes: [
            {
              leafId,
              paneKey: `${tabId}:${leafId}`,
              ptyId: null,
              title: `remote-pane-${w}-${t}`,
              cwd: wtPath,
              cols: 140,
              rows: 40,
              updatedAt: now - w * 1_000
            }
          ]
        }
      })
      workspaces[wtId] = {
        worktreeId: wtId,
        activeTabId: tabs[0].id,
        activeGroupId: tabs[0].groupId,
        revision: w + 1,
        tabs,
        groups: [
          {
            id: tabs[0].groupId,
            activeTabId: tabs[0].id,
            tabOrder: tabs.map((t) => t.id)
          }
        ]
      }
    }
    snapshots[envId] = { workspaces }
  }
  return snapshots
}

/**
 * Inject legacy spilled local-routed terminal entries into a `runtime:*` session partition
 * (mirroring older builds that left local or `folder:*` tabs in paired runtime partitions).
 */
export function injectLegacySpilledEntries(partitionSession, { hostId, spilledWorktrees, now }) {
  for (let i = 0; i < spilledWorktrees.length; i += 1) {
    const wt = spilledWorktrees[i]
    const wtId = wt.id
    const groupId = deterministicUuid(`spill-grp:${hostId}:${wtId}`)
    const tabId = deterministicUuid(`spill-tab:${hostId}:${wtId}`)
    const leafId = deterministicUuid(`spill-leaf:${hostId}:${wtId}`)
    const ts = now - (i + 1) * 60_000
    partitionSession.tabsByWorktree[wtId] = [
      {
        id: tabId,
        ptyId: null,
        worktreeId: wtId,
        title: `Legacy Spilled — ${wt.branch}`,
        defaultTitle: 'Terminal 1',
        generatedTitle: null,
        customTitle: null,
        color: null,
        viewMode: 'terminal',
        sortOrder: 0,
        createdAt: ts
      }
    ]
    partitionSession.terminalLayoutsByTabId[tabId] = {
      root: { type: 'leaf', leafId },
      activeLeafId: leafId,
      expandedLeafId: null,
      titlesByLeafId: { [leafId]: `zsh — ${wt.branch}` },
      lastGridsByLeafId: { [leafId]: { cols: 140, rows: 40 } }
    }
    partitionSession.unifiedTabs[wtId] = [
      {
        id: tabId,
        entityId: tabId,
        groupId,
        worktreeId: wtId,
        contentType: 'terminal',
        label: `Legacy Spilled — ${wt.branch}`,
        generatedLabel: null,
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: ts,
        lastFocusedAt: ts
      }
    ]
    partitionSession.tabGroups[wtId] = [
      {
        id: groupId,
        worktreeId: wtId,
        activeTabId: tabId,
        tabOrder: [tabId],
        recentTabIds: [tabId]
      }
    ]
    partitionSession.tabGroupLayouts[wtId] = { type: 'leaf', groupId }
    partitionSession.activeGroupIdByWorktree[wtId] = groupId
    partitionSession.activeTabIdByWorktree[wtId] = tabId
    partitionSession.activeTabTypeByWorktree[wtId] = 'terminal'
    partitionSession.lastVisitedAtByWorktreeId[wtId] = ts
  }
}

export function buildRuntimeEnvironments(remotePartitionsData, now) {
  return remotePartitionsData
    .filter((part) => part.kind === 'runtime')
    .map((part, idx) => {
      const endpointId = `ws-${part.targetId}`
      return {
        id: part.targetId,
        name: `Paired Host ${idx + 1}`,
        createdAt: now - (idx + 1) * 60_000,
        updatedAt: now - (idx + 1) * 60_000,
        pairingRevision: now - (idx + 1) * 60_000,
        lastUsedAt: null,
        runtimeId: null,
        source: 'manual',
        connectionDependency: 'ssh-tunnel',
        endpoints: [
          {
            id: endpointId,
            kind: 'websocket',
            label: 'WebSocket',
            endpoint: `ws://192.0.2.${20 + idx}:6768`,
            deviceToken: `rig-token-${part.targetId}`,
            publicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
          }
        ],
        preferredEndpointId: endpointId
      }
    })
}

export function populateSqliteScaleData(userDataDir, { orchestrationMb, agentSessionMb }) {
  const results = {}
  const orchPath = path.join(userDataDir, 'orchestration.db')
  if (orchestrationMb > 0 && fs.existsSync(orchPath)) {
    const db = new DatabaseSync(orchPath)
    try {
      const targetBytes = orchestrationMb * 1024 * 1024
      const currentSize = fs.statSync(orchPath).size
      const payload = 'x'.repeat(2048)
      db.exec('BEGIN')
      db.exec(
        'CREATE TABLE IF NOT EXISTS _perf_scale_history (id INTEGER PRIMARY KEY AUTOINCREMENT, session_key TEXT NOT NULL, created_at INTEGER NOT NULL, payload TEXT NOT NULL)'
      )
      db.exec(
        'CREATE INDEX IF NOT EXISTS _idx_perf_scale_history_key ON _perf_scale_history (session_key, created_at)'
      )
      const stmt = db.prepare(
        'INSERT INTO _perf_scale_history (session_key, created_at, payload) VALUES (?, ?, ?)'
      )
      const neededRows = Math.max(0, Math.ceil((targetBytes - currentSize) / 2400))
      const now = Date.now()
      for (let i = 0; i < neededRows; i += 1) {
        stmt.run(`session-${i % 2000}`, now - i * 1000, `${i}:${payload}`)
      }
      db.exec('COMMIT')
      results.orchestration = {
        path: orchPath,
        insertedRows: neededRows,
        sizeMb: Math.round((fs.statSync(orchPath).size / 1048576) * 10) / 10
      }
    } finally {
      db.close()
    }
  }

  const candidates = [
    path.join(userDataDir, 'agent-session-domain.db'),
    path.join(userDataDir, 'agent-session-journal.db')
  ]
  const sessionDbPath = candidates.find((p) => fs.existsSync(p))
  if (agentSessionMb > 0 && sessionDbPath) {
    const db = new DatabaseSync(sessionDbPath)
    try {
      const targetBytes = agentSessionMb * 1024 * 1024
      const currentSize = fs.statSync(sessionDbPath).size
      const payload = 'assistant turn output chunk — '.repeat(120)
      db.exec('BEGIN')
      db.exec(
        'CREATE TABLE IF NOT EXISTS _perf_scale_turns (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, turn_index INTEGER NOT NULL, body TEXT NOT NULL)'
      )
      db.exec(
        'CREATE INDEX IF NOT EXISTS _idx_perf_scale_turns_chat ON _perf_scale_turns (chat_id, turn_index)'
      )
      const stmt = db.prepare(
        'INSERT INTO _perf_scale_turns (chat_id, turn_index, body) VALUES (?, ?, ?)'
      )
      const neededRows = Math.max(0, Math.ceil((targetBytes - currentSize) / 3900))
      for (let i = 0; i < neededRows; i += 1) {
        stmt.run(`chat-${i % 3000}`, i, `${i}:${payload}`)
      }
      db.exec('COMMIT')
      results.agentSession = {
        path: sessionDbPath,
        insertedRows: neededRows,
        sizeMb: Math.round((fs.statSync(sessionDbPath).size / 1048576) * 10) / 10
      }
    } finally {
      db.close()
    }
  }
  return results
}
