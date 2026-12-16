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
  provisioningHost() {
    return this.getWorktreeTerminalProvisioningHost()
  }
  startStatusOf(paneKey: string) {
    return this.paneStartStatuses.peek(paneKey)
  }
  /** The host window closed and the runtime fell back to serving without one. */
  closeHostWindow() {
    this.restoreHeadlessGraphAuthority()
  }
  writesMainRowsOf(worktreeId: string) {
    return this.mainWritesSessionRows(worktreeId)
  }
  resumeOutcomeOf(paneKey: string) {
    return this.paneResumeOutcomes.peek(paneKey)
  }
  projectionHost() {
    return this.getMobileSessionProjectionHost()
  }
  leafRecord(tabId: string, leafId: string) {
    return this.leaves.get(this.getLeafKey(tabId, leafId))
  }
  adoptedTitleForPty(ptyId: string) {
    const pty = this.ptysById.get(ptyId)
    return pty ? this.getAdoptedPtyTitle(pty) : null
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
      setWorkspaceSession: write,
      applyLayoutCommand: async (
        command: LayoutCommand,
        hostIds: readonly string[] = [],
        run: LayoutCommandRunOptions = {}
      ) => {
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
          run.onEffects?.(change.effects)
        }
        return change.value
      },
      getSettings: () => ({}),
      persistPtyBinding: () => true,
      flushOrThrow: () => undefined
    })
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake carries every store method a default-tab create reaches.
  const runtime = new Runtime(store as never, undefined, deps)
  Object.assign(runtime, {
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
  runtime.setPtyController({
    spawn: committingSpawn(runtime, spawn),
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null
  })
  const renameTerminal = vi.fn<RuntimeNotifier['renameTerminal']>()
  runtime.setNotifier({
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
  return { runtime, store, spawn, renameTerminal, session: () => session }
}

// A worktree with `count` terminal tabs, as `orca terminal` sees it from that worktree's directory.
export async function setupTerminals(count: number, deps?: RuntimeConstructionDependencies) {
  const { runtime, store } = createLayoutOwnerRuntime(OrcaRuntimeService, deps)
  const worktree = `id:${WORKTREE_ID}`
  const resolved = { id: WORKTREE_ID, repoId: 'repo-1', path: '/workspace', connectionId: null }
  Object.assign(store, {
    getWorkspaceSessionHostIds: () => ['local'],
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined
  })
  Object.assign(runtime, {
    resolveWorkspaceSelector: async () => resolved,
    getResolvedWorktreeMap: async () => new Map([[WORKTREE_ID, resolved]])
  })
  const terminals: Awaited<ReturnType<typeof runtime.createTerminal>>[] = []
  for (let index = 0; index < count; index += 1) {
    terminals.push(await runtime.createTerminal(worktree, {}))
  }
  const group = store.getWorkspaceSession().tabGroups?.[WORKTREE_ID]?.[0]
  if (!group) {
    throw new Error('the worktree has no tab group')
  }
  // The desktop window shows `tabId` in this worktree (the user clicked it).
  const showInWindow = async (tabId: string) => {
    runtime.attachWindow(1)
    await runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      viewByWorkspace: {
        [WORKTREE_ID]: {
          activeGroupId: group.id,
          activeTabByGroup: { [group.id]: tabId },
          recentTabsByGroup: { [group.id]: terminals.map((terminal) => terminal.tabId!) }
        }
      }
    })
  }
  return { runtime, terminals, showInWindow }
}
