import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { Repo, WorktreeVisibilityDefaults } from '#shared/repository/repo-types'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import { isLegacyRepoForExternalWorktreeVisibility } from '#shared/worktree/visibility/external-worktree-visibility'
import {
  buildKnownOrcaWorkspaceLayouts,
  classifyWorktreeOwnership
} from '#shared/worktree/visibility/ownership'
import {
  createWorktreeVisibilitySourceMatcher,
  resolveCustomWorktreeVisibilitySources
} from '#shared/worktree/visibility/visibility-sources'
import { WORKTREE_META_PERSISTED_DEFAULTS } from '#shared/worktree/metadata/meta-persisted-defaults'
import { shouldShowWorktree } from '#shared/worktree/visibility/worktree-visibility-resolution'
import { wslMoveHostHolding } from '../../../ipc/wsl/wsl-move-host-holding'
import { Store } from '../../loading-store/store'
import { exportRequestOf } from '../execution/wsl-move-driver-plan-export'
import { planWslMove } from './wsl-move-delta-plan'
import { readWslMoveDriveWorkspaces } from './wsl-move-drive-workspaces'
import { exportWslMoveManifest } from './wsl-move-manifest-export'

const UNC_HOME = '\\\\wsl.localhost\\Ubuntu\\home\\dev'

const now = (): Date => new Date(Date.UTC(2026, 11, 1))

const repo: Repo = {
  id: 'r',
  path: `${UNC_HOME}\\app`,
  displayName: 'app',
  badgeColor: '#000',
  addedAt: Date.UTC(2026, 9, 1),
  kind: 'git',
  externalWorktreeVisibilityLegacy: false
}

function storeWith(
  defaults: WorktreeVisibilityDefaults,
  repos: Repo[] = [],
  tabsByWorktree: Record<string, TerminalTab[]> = {},
  projectGroups: Partial<ProjectGroup>[] = []
): Store {
  const state = getDefaultPersistedState('/home/dev')
  return new Store({
    serializedState: JSON.stringify({
      ...state,
      repos,
      projectGroups,
      workspaceSession: { ...state.workspaceSession, tabsByWorktree },
      settings: { ...state.settings, worktreeVisibilityDefaults: defaults }
    })
  })
}

function isListed(store: Store, path: string): boolean {
  const [row] = store.getRepos()
  const settings = store.getSettings()
  const visibilitySource = createWorktreeVisibilitySourceMatcher(
    [row!.path],
    resolveCustomWorktreeVisibilitySources(row!, settings.worktreeVisibilityDefaults),
    []
  )(path)
  return shouldShowWorktree({
    worktree: { path },
    ownership: classifyWorktreeOwnership({
      repo: row!,
      worktree: { path, isMainWorktree: false },
      settings,
      knownOrcaLayouts: buildKnownOrcaWorkspaceLayouts(settings, row!),
      visibilitySource
    }),
    repo: row!,
    isLegacyRepoForVisibility: isLegacyRepoForExternalWorktreeVisibility(row!),
    isSelectedCheckout: false,
    visibilityDefaults: settings.worktreeVisibilityDefaults,
    importedExternalWorktreePaths: row!.importedExternalWorktreePaths,
    visibilitySource
  })
}

/** Moves the project to a new host and says where its worktree is listed, before and after. */
function moved(options: {
  defaults: WorktreeVisibilityDefaults
  row?: Partial<Repo>
  worktree?: string
  openTab?: boolean
  staysHere?: boolean
}): { here: boolean; onHost: boolean; hostTabs: number; hostImports?: string[] } {
  const worktree = options.worktree ?? 'app-wt'
  const path = `${UNC_HOME}\\${worktree}`
  const worktreeId = `r::${path}`
  const tab: TerminalTab = {
    id: 't',
    ptyId: `${worktreeId}@@00000001`,
    worktreeId,
    title: 'Terminal 1',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
  const desktop = storeWith(
    options.defaults,
    [{ ...repo, ...options.row }],
    options.openTab ? { [worktreeId]: [tab] } : {}
  )
  const { manifest, blockers } = exportWslMoveManifest(desktop, {
    migrationId: 'm1',
    now,
    distro: 'Ubuntu',
    destinationEnvironmentId: 'wsl:Ubuntu',
    generation: 1,
    repoIds: ['r'],
    folderWorkspaceIds: [],
    ...(options.staysHere ? { unmovedPaths: [path] } : {})
  })
  expect(blockers).toEqual([])
  const host = storeWith({ external: 'hide' })
  host.parts.orcadCatalogImports.stageOrcadMigrationCatalog(manifest, { now })
  host.parts.orcadCatalogImports.commitStagedOrcadMigrationCatalog(manifest, { now })
  const hostPath = `/home/dev/${worktree.replaceAll('\\', '/')}`
  return {
    here: isListed(desktop, path),
    onHost: isListed(host, hostPath),
    hostTabs: host.getWorkspaceSession().tabsByWorktree[`r::${hostPath}`]?.length ?? 0,
    hostImports: host.getRepos()[0]?.importedExternalWorktreePaths
  }
}

it('keeps showing worktrees the project showed by the app-wide setting', () => {
  expect(moved({ defaults: { external: 'show' } })).toEqual({
    here: true,
    onHost: true,
    hostTabs: 0
  })
})

it('keeps showing agent worktrees the project showed by the app-wide setting', () => {
  expect(
    moved({
      defaults: { external: 'hide', sourcePreferences: { builtIn: { claude: 'show' } } },
      worktree: 'app\\.claude\\worktrees\\fix'
    })
  ).toEqual({ here: true, onHost: true, hostTabs: 0 })
})

const SHOWN_BY_FOLDER_RULE = {
  defaults: {
    external: 'hide' as const,
    customSources: [{ id: 'trees', rootPath: `${UNC_HOME}\\trees` }],
    sourcePreferences: { custom: { trees: 'show' as const } }
  },
  worktree: 'trees\\fix',
  openTab: true
}

it('keeps a shown worktree with an open tab when only an app-wide folder rule shows it', () => {
  expect(moved(SHOWN_BY_FOLDER_RULE)).toEqual({
    here: true,
    onHost: true,
    hostTabs: 1,
    hostImports: ['/home/dev/trees/fix']
  })
})

it('gives the host no import for a workspace that stays here', () => {
  expect(moved({ ...SHOWN_BY_FOLDER_RULE, staysHere: true })).toEqual({
    here: true,
    onHost: false,
    hostTabs: 0
  })
})

it("keeps the project's own choice to hide, open tab or not", () => {
  expect(
    moved({
      defaults: { external: 'show' },
      row: { externalWorktreeVisibility: 'hide' },
      openTab: true
    })
  ).toEqual({ here: false, onHost: false, hostTabs: 1 })
})

const STAYS = 'C:\\trees\\fix'

/** Moves the project while its distro can't reach drive C, then says whether the host lists the folder. */
async function listedOnceItsDriveIsBack(options: {
  defaults?: WorktreeVisibilityDefaults
  createdByOrca?: boolean
}): Promise<boolean> {
  const state = getDefaultPersistedState('/home/dev')
  const worktreeId = `r::${STAYS}`
  const desktop = new Store({
    serializedState: JSON.stringify({
      ...state,
      repos: [repo],
      worktreeMeta: {
        [worktreeId]: {
          ...WORKTREE_META_PERSISTED_DEFAULTS,
          displayName: 'My fix',
          comment: '',
          isUnread: false,
          sortOrder: 0,
          lastActivityAt: 0,
          ...(options.createdByOrca ? { orcaCreatedAt: 1 } : {})
        }
      },
      settings: {
        ...state.settings,
        worktreeVisibilityDefaults: options.defaults ?? { external: 'hide' }
      }
    })
  })
  const driveWorkspaces = await readWslMoveDriveWorkspaces(
    {
      savedWorktreeIds: () => [worktreeId],
      guestWorktrees: async () => ({
        worktrees: [{ path: '/mnt/c/trees/fix', exists: false }],
        mounts: new Map()
      }),
      windowsFolderExists: async () => true
    },
    desktop.getRepos(),
    () => desktop.getWorkspaceSession(),
    'Ubuntu',
    []
  )
  const planned = planWslMove(
    tmpdir(),
    { repos: desktop.getRepos(), folderWorkspaces: [], projectGroups: [] },
    'Ubuntu',
    { repoIds: [], folderWorkspaceIds: [], highestGeneration: 0, repos: [] },
    undefined,
    {},
    driveWorkspaces
  )
  if (planned.outcome !== 'ready') {
    throw new Error(planned.code)
  }
  const { manifest } = exportWslMoveManifest(
    desktop,
    exportRequestOf(
      {
        plan: planned.plan,
        host: { environmentId: 'wsl:Ubuntu', capabilities: [] }
      },
      'm1',
      now()
    )
  )
  const host = storeWith({ external: 'hide' })
  host.parts.orcadCatalogImports.stageOrcadMigrationCatalog(manifest, { now })
  host.parts.orcadCatalogImports.commitStagedOrcadMigrationCatalog(manifest, { now })
  return isListed(host, '/mnt/c/trees/fix')
}

it('lets the host list a workspace that stays here once its drive is back', async () => {
  const folderRule: WorktreeVisibilityDefaults = {
    external: 'hide',
    customSources: [{ id: 'trees', rootPath: 'C:\\trees' }],
    sourcePreferences: { custom: { trees: 'show' } }
  }
  expect(await listedOnceItsDriveIsBack({ defaults: folderRule })).toBe(true)
  expect(await listedOnceItsDriveIsBack({ createdByOrca: true })).toBe(true)
  expect(await listedOnceItsDriveIsBack({})).toBe(false)
})

it('moves a second project into a group the host already has and both sides changed since', () => {
  const repos = ['a', 'b'].map((id) => ({
    ...repo,
    id,
    path: `${UNC_HOME}\\${id}`,
    projectGroupId: 'g'
  }))
  const desktop = storeWith({ external: 'hide' }, repos, {}, [{ id: 'g', name: 'Work' }])
  const host = storeWith({ external: 'hide' })
  const move = (id: string): void => {
    const projectGroups = host.getProjectGroups()
    const holding = wslMoveHostHolding([], { folderWorkspaces: [], projectGroups })
    const catalog = { repos: desktop.getRepos(), folderWorkspaces: [], projectGroups: [] }
    const selection = { repoIds: [id], folderWorkspaceIds: [] }
    const planned = planWslMove(tmpdir(), catalog, 'Ubuntu', holding, selection)
    if (planned.outcome !== 'ready') {
      throw new Error(planned.code)
    }
    const to = { plan: planned.plan, host: { environmentId: 'wsl:Ubuntu', capabilities: [] } }
    const { manifest } = exportWslMoveManifest(desktop, exportRequestOf(to, `m-${id}`, now()))
    host.parts.orcadCatalogImports.stageOrcadMigrationCatalog(manifest, { now })
    host.parts.orcadCatalogImports.commitStagedOrcadMigrationCatalog(manifest, { now })
  }
  move('a')
  host.updateProjectGroup('g', { name: 'On the host' })
  desktop.updateProjectGroup('g', { tabOrder: 7 })
  move('b')
  expect(host.getRepos().map((row) => row.projectGroupId)).toEqual(['g', 'g'])
  expect(host.getProjectGroups().map((g) => [g.id, g.name])).toEqual([['g', 'On the host']])
})
