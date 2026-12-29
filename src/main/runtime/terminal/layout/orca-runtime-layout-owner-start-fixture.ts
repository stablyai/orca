// Windowless layout-owner fixture applies commands in memory and starts main-owned terminals immediately.
import { vi } from 'vitest'
import type { RuntimeConstructionDependencies } from '../../construction/runtime-construction-dependencies'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { resolveHostId } from '../../../persistence/loading-store/workspace-sessions/session-host-partitions'
import {
  withDurableRuntimeStore,
  withRuntimePaneAdmission
} from '../../construction/test-context/runtime-durable-store-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { LayoutCommandRunOptions } from './runtime-layout-apply'
import { committingSpawn } from './bind-first-pane.test-fixture'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import type { PaneResumeOutcome } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'

export const REPO = {
  id: 'repo-1',
  path: '/workspace',
  displayName: 'repo',
  badgeColor: 'blue',
  addedAt: 1
}
export const WORKTREE_ID = 'repo-1::/workspace'

export class ProvisioningRuntime extends OrcaRuntimeService {
  startStatusOf(paneKey: string) {
    return this.parts.records.paneStarts.startStatuses.peek(paneKey)
  }
  /** The host window closed and the runtime fell back to serving without one. */
  closeHostWindow() {
    this.parts.graph.graphLifecycle.headlessFallback.restore()
  }
  writesMainRowsOf(worktreeId: string) {
    return this.parts.tabs.mainWritesSessionRows(worktreeId)
  }
  resumeOutcomeOf(paneKey: string) {
    return this.parts.records.paneStarts.resumeOutcomes.peek(paneKey)
  }
  projectionHost() {
    return this.parts.tabs.getMobileSessionProjectionHost()
  }
  leafRecord(tabId: string, leafId: string) {
    return this.parts.records.leaves.get(this.parts.records.getLeafKey(tabId, leafId))
  }
}

export function setupLayoutOwnerRuntime() {
  return createLayoutOwnerRuntime(ProvisioningRuntime)
}

function createLayoutOwnerRuntime<T extends OrcaRuntimeService>(
  Runtime: new (...args: ConstructorParameters<typeof OrcaRuntimeService>) => T,
  deps?: RuntimeConstructionDependencies
) {
  let session: WorkspaceSessionState = getDefaultWorkspaceSession()
  // As the Store does: every write tells main, which merges it into the rows it holds.
  const written = new Set<(hostId: string | null) => void>()
  const write = (next: WorkspaceSessionState): void => {
    session = next
    for (const listener of written) {
      listener('local')
    }
  }
  const store = withDurableRuntimeStore(
    withRuntimePaneAdmission({
      getRepos: () => [REPO],
      getRepo: (id: string) => (id === REPO.id ? REPO : undefined),
      getWorkspaceSession: () => session,
      onWorkspaceSessionWritten: (listener: (hostId: string | null) => void) => {
        written.add(listener)
        return () => written.delete(listener)
      },
      parts: {
        sessionSnapshots: { setWorkspaceSession: write },
        ptyBindings: { persistPtyBinding: () => true }
      },
      applyLayoutCommand: async (
        command: LayoutCommand,
        hostIds: readonly string[] = [],
        run: LayoutCommandRunOptions = {}
      ) => {
        if (run.admit && !run.admit([session])) {
          return { ok: false, code: 'tab_not_found' }
        }
        const live = { ...run.live, visibility: run.visibility }
        const change = applyCommandToSession(
          resolveHostId(hostIds[0]),
          session,
          command,
          undefined,
          live
        )
        if (change.session) {
          write(change.session)
        }
        // As the store does: a start, wake or restart's effects run after the write.
        if (change.value.ok && change.effects) {
          run.onEffects?.(change.effects, change.value.result)
        }
        return change.value
      },
      getSettings: () => ({})
    })
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake carries every store method a default-tab create reaches.
  const runtime = new Runtime(store as never, undefined, deps)
  const ownLaunchScope = runtime.parts.catalog.resolveTerminalWorkspaceLaunchScope
  Object.assign(runtime.parts.catalog, {
    resolveTerminalWorkspaceLaunchScope: vi.fn(async () => ({
      id: WORKTREE_ID,
      path: '/workspace',
      connectionId: null,
      repo: REPO,
      folderWorkspace: null
    }))
  })
  let spawned = 0
  const spawn = vi.fn(
    async (_args: {
      tabId?: string
      leafId?: string
      onResumeOutcome?: (ptyId: string, outcome: PaneResumeOutcome) => void
    }) => ({
      id: `pty-${++spawned}`
    })
  )
  runtime.parts.ptyHost.setPtyController({
    spawn: committingSpawn(runtime, spawn),
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null
  })
  const renameTerminal = vi.fn<RuntimeNotifier['renameTerminal']>()
  runtime.parts.window.setNotifier({
    worktreesChanged: vi.fn(),
    reposChanged: vi.fn(),
    activateWorktree: vi.fn(),
    createTerminal: vi.fn(),
    splitTerminal: vi.fn(),
    renameTerminal,
    focusTerminal: vi.fn(),
    closeTerminal: vi.fn(),
    terminalFitOverrideChanged: vi.fn(),
    terminalDriverChanged: vi.fn()
  })
  return { runtime, store, spawn, renameTerminal, ownLaunchScope, session: () => session }
}

export const OTHER_WORKTREE_ID = 'repo-1::/workspace-b'

// Worktrees with `count` terminal tabs each, as `orca terminal` sees them from their directories.
export async function setupTerminals(
  count: number,
  deps?: RuntimeConstructionDependencies,
  worktreeIds: readonly string[] = [WORKTREE_ID]
) {
  const { runtime, store, ownLaunchScope } = createLayoutOwnerRuntime(OrcaRuntimeService, deps)
  const rows = new Map(
    worktreeIds.map((id) => [
      id,
      { id, repoId: 'repo-1', path: id.slice(id.indexOf('::') + 2), connectionId: null }
    ])
  )
  const rowFor = (selector: string) =>
    rows.get(selector.replace(/^id:/, '')) ?? rows.get(worktreeIds[0]!)!
  Object.assign(store, {
    getWorkspaceSessionHostIds: () => ['local'],
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined
  })
  Object.assign(runtime.parts.catalog, {
    resolveWorkspaceSelector: async (selector: string) => rowFor(selector),
    getResolvedWorktreeMap: async () => rows,
    resolveTerminalWorkspaceLaunchScope: vi.fn(async (selector: string) => {
      const { id, path } = rowFor(selector)
      return { id, path, connectionId: null, repo: REPO, folderWorkspace: null }
    })
  })
  const terminals: Awaited<ReturnType<typeof runtime.parts.launches.createTerminal>>[] = []
  const worktreeOfTab = new Map<string, string>()
  for (const id of worktreeIds) {
    for (let index = 0; index < count; index += 1) {
      const terminal = await runtime.parts.launches.createTerminal(`id:${id}`, {})
      terminals.push(terminal)
      worktreeOfTab.set(terminal.tabId!, id)
    }
  }
  const groupOf = (id: string) => {
    const group = store.getWorkspaceSession().tabGroups?.[id]?.[0]
    if (!group) {
      throw new Error('the worktree has no tab group')
    }
    return group
  }
  // The desktop window shows each of `tabIds` in its worktree (the user clicked it).
  const showInWindow = async (...tabIds: string[]) => {
    runtime.parts.graph.attachWindow(1)
    const views = tabIds.map((tabId) => {
      const id = worktreeOfTab.get(tabId)!
      const group = groupOf(id)
      const tabs = terminals.filter((terminal) => worktreeOfTab.get(terminal.tabId!) === id)
      return [
        id,
        {
          activeGroupId: group.id,
          activeTabByGroup: { [group.id]: tabId },
          recentTabsByGroup: { [group.id]: tabs.map((terminal) => terminal.tabId!) }
        }
      ]
    })
    await runtime.parts.graph.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      viewByWorkspace: Object.fromEntries(views)
    })
  }
  // The active tab of `worktreeId` becomes a file, not a terminal.
  const openEditor = async (worktreeId: string): Promise<string> => {
    const tabId = `editor-${worktreeId}`
    const reply = await runtime.parts.layout.applyLayoutCommand({
      type: 'openEditorTab',
      workspace: worktreeId,
      tabId,
      fileId: 'notes.md',
      contentType: 'editor',
      file: { filePath: '/notes.md', relativePath: 'notes.md', language: 'markdown' }
    })
    if (!reply.ok) {
      throw new Error('the editor tab was refused')
    }
    worktreeOfTab.set(tabId, worktreeId)
    return tabId
  }
  // The desktop focuses `worktreeId` in the sidebar.
  const focus = (worktreeId: string) =>
    store.parts.sessionSnapshots.setWorkspaceSession({
      ...store.getWorkspaceSession(),
      activeWorktreeId: worktreeId
    })
  return { runtime, store, terminals, ownLaunchScope, showInWindow, openEditor, focus }
}
