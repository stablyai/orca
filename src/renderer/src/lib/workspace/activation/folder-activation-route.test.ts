import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { activateAndRevealFolderWorkspaceWithOutcome } from './worktree-activation'
import { folderActivationRouteHostId } from './folder-activation-route'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
const bots = vi.hoisted(() => ({
  list: new Array<{ name: string; folderWorkspaceId: string; hostId: string }>()
}))
vi.mock('@/lib/bot-catalog-snapshot', () => ({ readBots: () => bots.list }))

const initialState = useAppStore.getInitialState()
const FOLDER_ID = 'fw-shared'

function folder(executionHostId: ExecutionHostId, groupId: string): FolderWorkspace {
  const workspace: FolderWorkspace = {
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
  }
  return workspace
}

function group(id: string, executionHostId: ExecutionHostId): ProjectGroup {
  const projectGroup: ProjectGroup = {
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
  }
  return projectGroup
}

/** Sets the store fields activation reads; the fixtures carry only those. */
function setStore(fields: Record<string, unknown>): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests set only fields activation reads, in the shapes it reads them.
  useAppStore.setState(fields as Partial<AppState>)
}

function setPairedWebClient(on: boolean): void {
  if (on) {
    Reflect.set(globalThis, '__ORCA_WEB_CLIENT__', true)
  } else {
    Reflect.deleteProperty(globalThis, '__ORCA_WEB_CLIENT__')
  }
}

// The same folder id on this computer and on a paired runtime, with the local copy selected and
// every path check refusing unless a test lets one copy through.
const pathChecks: (string | null)[] = []
let openTransports = new Set<string | null>()
beforeEach(() => {
  pathChecks.length = 0
  openTransports = new Set()
  setStore({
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
      const transport = runtimeEnvironmentId ?? null
      pathChecks.push(transport)
      return openTransports.has(transport)
        ? { exists: true, path: '/srv/example' }
        : { exists: false, reason: 'missing', path: '/srv/example' }
    }
  })
})

afterEach(() => {
  setPairedWebClient(false)
  useAppStore.setState(initialState, true)
  bots.list = []
  vi.mocked(toast.error).mockReset()
})

function lastNotice(): { title: unknown; id: unknown } {
  const [title, options] = vi.mocked(toast.error).mock.calls.at(-1) ?? []
  return { title, id: options?.id }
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
    setStore({ settings: { ...useAppStore.getState().settings, botsEnabled: false } })
    activateAndRevealFolderWorkspaceWithOutcome(FOLDER_ID, { executionHostId: 'local' })
    expect(lastNotice().title).toBe('Folder not found')
  })

  it("never lets a conflicting host and runtime check the other twin's path", () => {
    // Only the runtime copy's folder is there; the local copy's is missing.
    openTransports = new Set(['env-a'])
    const outcome = activateAndRevealFolderWorkspaceWithOutcome(FOLDER_ID, {
      executionHostId: 'local',
      runtimeEnvironmentId: 'env-a'
    })
    expect(pathChecks).toEqual([null])
    expect(outcome).toEqual({ refused: { reason: 'path-blocked', failureNotified: true } })
    expect(lastNotice().id).toBe(`folder-path-blocked:local:${FOLDER_ID}`)
  })

  it('opens the twin whose path passed, through its own runtime', () => {
    openTransports = new Set(['env-a'])
    const outcome = activateAndRevealFolderWorkspaceWithOutcome(FOLDER_ID, {
      executionHostId: 'runtime:env-a',
      runtimeEnvironmentId: null,
      revealInSidebar: false,
      providesInitialSurface: true
    })
    expect(pathChecks).toEqual(['env-a'])
    expect('opened' in outcome).toBe(true)
    const state = useAppStore.getState()
    expect([state.activeWorktreeId, state.activeWorkspaceExecutionHostId]).toEqual([
      folderWorkspaceKey(FOLDER_ID),
      'runtime:env-a'
    ])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('keeps a desktop SSH folder on no runtime', () => {
    setStore({
      folderWorkspaces: [{ ...folder('ssh:box', 'group-ssh'), connectionId: 'box' }],
      projectGroups: [{ ...group('group-ssh', 'ssh:box'), connectionId: 'box' }],
      activeWorkspaceExecutionHostId: null
    })
    const state = useAppStore.getState()
    expect(getFolderWorkspaceHostId(state.folderWorkspaces![0], state.projectGroups)).toBe(
      'ssh:box'
    )
    activateAndRevealFolderWorkspaceWithOutcome(FOLDER_ID, { runtimeEnvironmentId: null })
    activateAndRevealFolderWorkspaceWithOutcome(FOLDER_ID, { executionHostId: 'ssh:box' })
    expect(pathChecks).toEqual([null, null])
    expect(lastNotice().id).toBe(`folder-path-blocked:ssh:box:${FOLDER_ID}`)
  })

  it('opens the selected twin with its host carried through, when the caller names none', () => {
    for (const [selected, transport] of [
      ['local', null],
      ['runtime:env-a', 'env-a']
    ] as const) {
      // Only the selected twin's path passes; the other twin's is missing.
      openTransports = new Set([transport])
      pathChecks.length = 0
      const setActive = vi.fn(useAppStore.getState().setActiveFolderWorkspace)
      const recordVisit = vi.fn()
      setStore({
        activeWorkspaceExecutionHostId: selected,
        setActiveFolderWorkspace: setActive,
        recordWorktreeVisit: recordVisit
      })
      const outcome = activateAndRevealFolderWorkspaceWithOutcome(FOLDER_ID, {
        revealInSidebar: false,
        providesInitialSurface: true
      })
      expect(pathChecks).toEqual([transport])
      expect('opened' in outcome).toBe(true)
      expect(setActive).toHaveBeenCalledWith(FOLDER_ID, selected)
      expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe(selected)
      expect(recordVisit).toHaveBeenCalledWith(folderWorkspaceKey(FOLDER_ID))
    }
    expect(toast.error).not.toHaveBeenCalled()
  })

  it("checks a paired web client's local and SSH folders through its server, even when told none", () => {
    setPairedWebClient(true)
    setStore({
      runtimeEnvironments: [{ id: 'env-web', name: 'Server' }],
      folderWorkspaces: [folder('local', 'group-local')],
      projectGroups: [group('group-local', 'local')],
      activeWorkspaceExecutionHostId: null
    })
    activateAndRevealFolderWorkspaceWithOutcome(FOLDER_ID, { runtimeEnvironmentId: null })
    setStore({
      folderWorkspaces: [{ ...folder('ssh:box', 'group-ssh'), connectionId: 'box' }],
      projectGroups: [{ ...group('group-ssh', 'ssh:box'), connectionId: 'box' }]
    })
    activateAndRevealFolderWorkspaceWithOutcome(FOLDER_ID, { runtimeEnvironmentId: null })
    expect(pathChecks).toEqual(['env-web', 'env-web'])
  })

  it("opens an older SSH folder on the host its repos give it, not this computer's", () => {
    // Neither the folder nor its group saved a host; the repo inside it is on SSH target box.
    const legacy: FolderWorkspace = {
      ...folder('local', 'group-legacy'),
      executionHostId: undefined
    }
    const repo: Repo = {
      id: 'repo-api',
      path: `${legacy.folderPath}/api`,
      displayName: 'api',
      badgeColor: '#000',
      addedAt: 0,
      projectGroupId: 'group-legacy',
      connectionId: 'box'
    }
    const setActive = vi.fn(useAppStore.getState().setActiveFolderWorkspace)
    setStore({
      folderWorkspaces: [legacy],
      projectGroups: [{ ...group('group-legacy', 'local'), executionHostId: undefined }],
      repos: [repo],
      activeWorkspaceExecutionHostId: null,
      setActiveFolderWorkspace: setActive
    })
    activateAndRevealFolderWorkspaceWithOutcome(FOLDER_ID)
    expect(lastNotice().id).toBe(`folder-path-blocked:ssh:box:${FOLDER_ID}`)
    openTransports = new Set([null])
    const outcome = activateAndRevealFolderWorkspaceWithOutcome(FOLDER_ID, {
      revealInSidebar: false,
      providesInitialSurface: true
    })
    expect(pathChecks).toEqual([null, null])
    expect('opened' in outcome).toBe(true)
    expect(setActive).toHaveBeenCalledWith(FOLDER_ID, 'ssh:box')
  })
})
