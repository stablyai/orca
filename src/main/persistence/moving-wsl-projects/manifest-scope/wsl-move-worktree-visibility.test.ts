import { expect, it } from 'vitest'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import type { Repo, WorktreeVisibilityDefaults } from '../../../../shared/repository/repo-types'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import { isLegacyRepoForExternalWorktreeVisibility } from '../../../../shared/worktree/visibility/external-worktree-visibility'
import {
  buildKnownOrcaWorkspaceLayouts,
  classifyWorktreeOwnership
} from '../../../../shared/worktree/visibility/ownership'
import {
  createWorktreeVisibilitySourceMatcher,
  resolveCustomWorktreeVisibilitySources
} from '../../../../shared/worktree/visibility/visibility-sources'
import { shouldShowWorktree } from '../../../../shared/worktree/visibility/worktree-visibility-resolution'
import { Store } from '../../loading-store/store'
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
  tabsByWorktree: Record<string, TerminalTab[]> = {}
): Store {
  const state = getDefaultPersistedState('/home/dev')
  return new Store({
    serializedState: JSON.stringify({
      ...state,
      repos,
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
