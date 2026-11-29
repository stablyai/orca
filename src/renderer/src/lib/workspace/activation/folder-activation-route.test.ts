import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { activateAndRevealFolderWorkspaceWithOutcome } from './worktree-activation'
import { folderActivationRouteHostId } from './folder-activation-route'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
const bots = vi.hoisted(() => ({ list: [] as unknown[] }))
vi.mock('@/lib/bot-catalog-snapshot', () => ({ readBots: () => bots.list }))

const initialState = useAppStore.getInitialState()
const FOLDER_ID = 'fw-shared'

function folder(executionHostId: ExecutionHostId, groupId: string): FolderWorkspace {
  return {
    id: FOLDER_ID,
    projectGroupId: groupId,
    executionHostId,
    name: 'Example',
    folderPath: `/srv/${groupId}/example`,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 1,
    lastActivityAt: 0,
    createdAt: 1,
    updatedAt: 1
  } as FolderWorkspace
}

function group(id: string, executionHostId: ExecutionHostId): ProjectGroup {
  return {
    id,
    executionHostId,
    name: id,
    parentPath: `/srv/${id}`,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1
  } as ProjectGroup
}

// The same folder id on this computer and on a paired runtime, with the local copy selected and
// every path check refusing, so each activation stops at the notice.
const pathChecks: (string | null)[] = []
beforeEach(() => {
  pathChecks.length = 0
  useAppStore.setState({
    folderWorkspaces: [folder('local', 'group-local'), folder('runtime:env-a', 'group-runtime')],
    projectGroups: [group('group-local', 'local'), group('group-runtime', 'runtime:env-a')],
    repos: [],
    worktreesByRepo: {},
    activeWorktreeId: folderWorkspaceKey(FOLDER_ID),
    activeWorkspaceExecutionHostId: 'local',
    getFreshFolderWorkspacePathStatus: (
      _request: unknown,
      { runtimeEnvironmentId }: { runtimeEnvironmentId?: string | null }
    ) => {
      pathChecks.push(runtimeEnvironmentId ?? null)
      return { exists: false, reason: 'missing', path: '/srv/example' }
    }
  } as unknown as Partial<AppState>)
})

afterEach(() => {
  useAppStore.setState(initialState, true)
  bots.list = []
  vi.mocked(toast.error).mockReset()
})

function lastNotice(): { title: unknown; id: unknown } {
  const [title, options] = vi.mocked(toast.error).mock.calls.at(-1) ?? []
  return { title, id: (options as { id?: unknown } | undefined)?.id }
}

describe('folder activation route', () => {
  it('names the caller host, else the runtime it routed to, else none', () => {
    expect(folderActivationRouteHostId({ executionHostId: 'ssh:box' })).toBe('ssh:box')
    expect(folderActivationRouteHostId({ runtimeEnvironmentId: 'env-a' })).toBe('runtime:env-a')
    expect(folderActivationRouteHostId({ runtimeEnvironmentId: null })).toBeUndefined()
    expect(folderActivationRouteHostId(undefined)).toBeUndefined()
  })

  it("binds a runtime-only route's twin, path check and notice to that runtime", () => {
    const outcome = activateAndRevealFolderWorkspaceWithOutcome(FOLDER_ID, {
      runtimeEnvironmentId: 'env-a'
    })
    expect(outcome).toEqual({ refused: { reason: 'path-blocked', failureNotified: true } })
    expect(pathChecks).toEqual(['env-a'])
    expect(lastNotice().id).toBe(`folder-path-blocked:runtime:env-a:${FOLDER_ID}`)
  })

  it('binds an explicit local route and an inferred one to the local twin', () => {
    activateAndRevealFolderWorkspaceWithOutcome(FOLDER_ID, { executionHostId: 'local' })
    activateAndRevealFolderWorkspaceWithOutcome(FOLDER_ID)
    expect(pathChecks).toEqual([null, null])
    expect(vi.mocked(toast.error).mock.calls.map(([, options]) => options?.id)).toEqual([
      `folder-path-blocked:local:${FOLDER_ID}`,
      `folder-path-blocked:local:${FOLDER_ID}`
    ])
  })

  it("gives a bot's Home its own notice only on the host whose bot it is", () => {
    bots.list = [{ name: 'Scout', folderWorkspaceId: FOLDER_ID, hostId: 'runtime:env-a' }]
    activateAndRevealFolderWorkspaceWithOutcome(FOLDER_ID, { executionHostId: 'runtime:env-a' })
    expect(lastNotice().title).toBe("Couldn't open Home")
    activateAndRevealFolderWorkspaceWithOutcome(FOLDER_ID, { executionHostId: 'local' })
    expect(lastNotice().title).toBe('Folder not found')
  })

  it('treats a Home as a plain folder with bots off', () => {
    bots.list = [{ name: 'Scout', folderWorkspaceId: FOLDER_ID, hostId: 'local' }]
    useAppStore.setState((state) => ({
      settings: { ...state.settings, botsEnabled: false } as AppState['settings']
    }))
    activateAndRevealFolderWorkspaceWithOutcome(FOLDER_ID, { executionHostId: 'local' })
    expect(lastNotice().title).toBe('Folder not found')
  })
})
