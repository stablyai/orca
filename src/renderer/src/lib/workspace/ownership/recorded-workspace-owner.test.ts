import { describe, expect, it } from 'vitest'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { isHostedBotChatTab } from '../../../../../shared/bots/bot-home-tab'
import { hostlessChatsAreLocal } from './recorded-workspace-owner'
import type { WorktreeRuntimeOwnerState } from './worktree-runtime-owner-state'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

const HOME = 'folder:home'
const restoredHome = { contentType: 'agent-session', entityId: 'home', worktreeId: HOME } as const
const bot = { folderWorkspaceId: 'home', chatSessionId: 'home' } as const

function group(id: string, executionHostId?: string): ProjectGroup {
  return {
    id,
    name: id,
    parentPath: null,
    ...(executionHostId ? { executionHostId } : {}),
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 0,
    updatedAt: 0
  }
}

// A full catalog, as the app holds it once loaded: repos and project groups listed, not left out.
function catalog(
  folderWorkspaces: FolderWorkspace[],
  extra: Partial<WorktreeRuntimeOwnerState> = {}
): WorktreeRuntimeOwnerState {
  return {
    repos: [],
    projectGroups: [group('group-1'), group('paired-group', 'runtime:env-1')],
    folderWorkspaces,
    ...extra
  }
}

/** Whether the bot on `hostId` claims the restored Home, as every Home test asks. */
const claims = (state: WorktreeRuntimeOwnerState, hostId: ExecutionHostId = 'local'): boolean =>
  isHostedBotChatTab(restoredHome, { ...bot, hostId }, hostlessChatsAreLocal(state, HOME))

// A Home restored without a host is claimed only when this app's records own its workspace.
describe('claiming a Home restored without a host', () => {
  const own = catalog([makeFolderWorkspace({ id: 'home' })])

  it("is the local bot's when this app's records own the workspace", () => {
    expect(claims(own)).toBe(true)
    // A restored route naming this app is no reason to refuse.
    expect(
      claims({ ...own, restoredRuntimeHostIdByWorkspaceSessionKey: { [HOME]: 'local' } })
    ).toBe(true)
  })

  it("is nobody's when the records name another host, no host, or two", () => {
    const paired = catalog([
      makeFolderWorkspace({
        id: 'home',
        projectGroupId: 'paired-group',
        executionHostId: 'runtime:env-1'
      })
    ])
    const twins = catalog(
      [
        makeFolderWorkspace({ id: 'home', executionHostId: 'local' }),
        makeFolderWorkspace({
          id: 'home',
          projectGroupId: 'paired-group',
          executionHostId: 'runtime:env-1'
        })
      ],
      // Selecting one twin is not ownership evidence.
      { activeWorktreeId: HOME, activeWorkspaceExecutionHostId: 'local' }
    )
    expect(claims(paired)).toBe(false)
    expect(claims(catalog([]))).toBe(false)
    expect(claims(twins)).toBe(false)
  })

  it('waits while a restored session names another host whose records have not arrived', () => {
    // Startup lists this app's records first; the restored route is the only sign of the other host.
    const restoredElsewhere = {
      ...own,
      restoredRuntimeHostIdByWorkspaceSessionKey: { [HOME]: 'runtime:env-1' as const }
    }
    expect(claims(restoredElsewhere)).toBe(false)
    // Hydration clears the hint once that host is listed; the records then decide.
    expect(claims({ ...restoredElsewhere, restoredRuntimeHostIdByWorkspaceSessionKey: {} })).toBe(
      true
    )
  })

  it("is never a paired or SSH bot's, even in a workspace this app owns", () => {
    for (const hostId of ['runtime:env-1', 'ssh:box'] as const) {
      expect(claims(own, hostId)).toBe(false)
    }
  })
})
