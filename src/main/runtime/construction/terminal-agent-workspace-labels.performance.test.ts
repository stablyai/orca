import { afterEach, describe, expect, it, vi } from 'vitest'
import { partialRuntimeStore } from './test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../orca-runtime'
import type { ResolvedWorktree } from '../workspaces/catalog/runtime-worktree-path-identity'
import type { RuntimeResolvedWorktreeCache } from '../workspaces/catalog/runtime-resolved-worktree-cache'
import type { TerminalAgentPhonePush } from '../push/notifications/terminal-agent-phone-push'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../shared/project/groups/project-group-types'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { findFolderWorkspace } from '../../persistence/restoring-sessions/folder-workspace-index'
import {
  ProjectGroupPersistenceOperations,
  type ProjectGroupMutationOperations
} from '../../persistence/tracking-repos/project-group-operations'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'

type LabelRuntime = {
  resolvedWorktrees: RuntimeResolvedWorktreeCache
  terminalAgentPhonePush: TerminalAgentPhonePush
  readTerminalAgentWorkspaceLabels: (
    worktreeId: string,
    paneKey: string
  ) => { repoLabel?: string; worktreeLabel?: string }
}

const PANE = 'tab-1:leaf-1'

function worktree(id: string, fields: Partial<ResolvedWorktree> = {}): ResolvedWorktree {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a catalog row holding only the fields the label reader uses
  return {
    id,
    repoId: 'repo-1',
    hostId: 'local',
    displayName: id,
    branch: id,
    ...fields
  } as unknown as ResolvedWorktree
}

/** Rows whose `id` reads are counted: a scan, or building an index, reads every row's id. */
function countedIds<T extends { id: string }>(items: T[]): { list: T[]; reads: () => number } {
  let reads = 0
  for (const item of items) {
    const id = item.id
    Object.defineProperty(item, 'id', {
      enumerable: true,
      get: () => {
        reads += 1
        return id
      }
    })
  }
  return { list: items, reads: () => reads }
}

function runtimeWith(
  store: Parameters<typeof partialRuntimeStore>[0],
  row: Partial<AgentStatusIpcPayload> = {}
) {
  const runtime = new OrcaRuntimeService(partialRuntimeStore(store))
  const hookRow: AgentStatusIpcPayload = {
    paneKey: PANE,
    agentType: 'claude',
    connectionId: null,
    prompt: 'go',
    state: 'done',
    receivedAt: 1,
    stateStartedAt: 1,
    ...row
  }
  vi.spyOn(runtime.agentTransitions, 'latestRow').mockReturnValue(hookRow)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reaching the runtime's own label reader and phone consumer
  return { runtime, internals: runtime as unknown as LabelRuntime, hookRow }
}

async function publish(internals: LabelRuntime, worktrees: ResolvedWorktree[]): Promise<void> {
  await internals.resolvedWorktrees.getSnapshot(
    async () => ({ worktrees, platformByRepoId: new Map() }),
    60_000,
    0
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('terminal agent completion labels', () => {
  it.each([750, 7_500])('reads no catalog rows per finish with %i worktrees', async (count) => {
    const target = `repo-1::/w/${count - 1}`
    const { list, reads } = countedIds(
      Array.from({ length: count }, (_, index) => worktree(`repo-1::/w/${index}`))
    )
    const { internals } = runtimeWith({})
    await publish(internals, list)
    const published = reads()
    for (let finish = 0; finish < 20; finish += 1) {
      // The production consumer on a desktop host: it prepares the alert, then the window owns it.
      internals.terminalAgentPhonePush.observe({
        kind: 'moved',
        paneKey: PANE,
        workspace: { worktreeId: target, sshHostId: null },
        from: 'working',
        to: 'done',
        at: finish,
        transition: 'turn-finished'
      })
    }
    expect(published).toBeGreaterThanOrEqual(count)
    expect(reads() - published).toBe(0)
    expect(internals.readTerminalAgentWorkspaceLabels(target, PANE).worktreeLabel).toBe(target)
  })

  it('names the pane’s own host’s workspace when two hosts share its id', async () => {
    const id = 'repo-1::/w/shared'
    const { internals } = runtimeWith({}, { connectionId: 'box' })
    await publish(internals, [
      worktree(id, { displayName: 'local copy' }),
      worktree(id, { hostId: 'ssh:box', displayName: 'remote copy' })
    ])
    expect(internals.readTerminalAgentWorkspaceLabels(id, PANE).worktreeLabel).toBe('remote copy')
  })

  it('falls back to stored metadata for a row the catalog does not index', async () => {
    const id = 'repo-1::/w/legacy'
    const { internals } = runtimeWith({
      getWorktreeMeta: (worktreeId: string) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: metadata holding only the field the label reader uses
        (worktreeId === id ? { displayName: 'from metadata' } : undefined) as never
    })
    await publish(internals, [worktree(id, { hostId: undefined, displayName: 'unindexed' })])
    expect(internals.readTerminalAgentWorkspaceLabels(id, PANE).worktreeLabel).toBe('from metadata')
  })

  it('follows folder and group catalog changes while indexing them only on change', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: persisted state holding only the catalogs read here
    const state = { projectGroups: [], folderWorkspaces: [] } as unknown as PersistedState
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: group reads touch only state
    const groups = new ProjectGroupPersistenceOperations({
      state
    } as unknown as ProjectGroupMutationOperations)
    const folders = countedIds(
      Array.from(
        { length: 1_000 },
        (_, index) =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a folder holding only the fields the label reader uses
          ({ id: `f${index}`, name: `folder ${index}`, projectGroupId: 'g1' }) as FolderWorkspace
      )
    )
    state.folderWorkspaces = folders.list
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a group holding only the fields the label reader uses
    state.projectGroups = [{ id: 'g1', name: 'Group one' } as ProjectGroup]
    const { internals } = runtimeWith({
      getFolderWorkspace: (id) => findFolderWorkspace(state.folderWorkspaces ?? [], id),
      getProjectGroup: (id) => groups.getProjectGroup(id)
    })
    const label = () => internals.readTerminalAgentWorkspaceLabels(folderWorkspaceKey('f999'), PANE)

    expect(label()).toEqual({ repoLabel: 'Group one', worktreeLabel: 'folder 999' })
    const indexed = folders.reads()
    for (let finish = 0; finish < 20; finish += 1) {
      label()
    }
    expect(folders.reads()).toBe(indexed)

    // Renames edit the indexed records; created folders and groups replace or grow their lists.
    state.folderWorkspaces[999].name = 'renamed'
    state.projectGroups![0].name = 'Group renamed'
    expect(label()).toEqual({ repoLabel: 'Group renamed', worktreeLabel: 'renamed' })
    state.folderWorkspaces = [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above
      { id: 'f999', name: 'moved', projectGroupId: 'g2' } as FolderWorkspace
    ]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above
    state.projectGroups!.push({ id: 'g2', name: 'Group two' } as ProjectGroup)
    expect(label()).toEqual({ repoLabel: 'Group two', worktreeLabel: 'moved' })
  })
})
