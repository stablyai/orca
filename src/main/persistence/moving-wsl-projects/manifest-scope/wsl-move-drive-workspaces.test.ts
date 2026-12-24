// `C:\trees\app-wt` is `/mnt/c/trees/app-wt` to the host. The first test takes one through the real
// plan, export, journal, host import and desktop seed; the rest pin what stays on this computer.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { WORKTREE_META_PERSISTED_DEFAULTS } from '../../../../shared/worktree/metadata/meta-persisted-defaults'
import {
  applyPreparedOrcadMigrationDormantState,
  prepareOrcadMigrationDormantState
} from '../../migrating-orcad-catalog/destination/orcad-dormant-state-records'
import { collectOrcadMigrationSourceDormantState } from '../../migrating-orcad-catalog/source/dormancy/orcad-source-dormant-state'
import { listWslMoveCutovers } from '../cutover-recovery/wsl-move-cutover-journal'
import { wslMoveDesktopRewriteContext } from '../desktop-state/wsl-move-desktop-rewrite'
import { resetWslMoveDesktopRewriteStoresForTests } from '../desktop-state/wsl-move-desktop-rewrite-stores'
import { applyWslMoveHostSessionSeed } from '../desktop-state/wsl-move-main-rewrite-stores'
import { wslMoveRewriteScope } from '../desktop-state/wsl-move-rewrite-scope'
import { journalWslMove, planWslMove } from './wsl-move-delta-plan'
import {
  hasUnsettledWslMoveDriveTabs,
  readWslMoveDriveWorkspaces,
  type WslGuestWorktrees,
  type WslMoveDriveWorkspacePorts
} from './wsl-move-drive-workspaces'
import { exportWslMoveManifest } from './wsl-move-manifest-export'

const APP: Repo = {
  id: 'app',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\app',
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 0
}
const HERE = 'app::C:\\trees\\App-wt'
const GONE = 'app::C:\\trees\\gone'
const ON_HOST = 'app::/mnt/c/trees/App-wt'

const DETAILS: WorktreeMeta = {
  ...WORKTREE_META_PERSISTED_DEFAULTS,
  displayName: '',
  comment: '',
  isUnread: false,
  sortOrder: 0,
  lastActivityAt: 0
}

const terminal = (worktreeId: string, id: string): TerminalTab => ({
  id,
  ptyId: null,
  worktreeId,
  title: 'Terminal',
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 0,
  startupCwd: worktreeId.slice('app::'.length)
})

const guest = (
  worktrees: Record<string, boolean>,
  mounts: Record<string, string> = { C: '/mnt/c' }
): WslGuestWorktrees => ({
  worktrees: Object.entries(worktrees).map(([path, exists]) => ({ path, exists })),
  mounts: new Map(Object.entries(mounts))
})

const read = (
  session: Pick<WorkspaceSessionState, 'tabsByWorktree'>,
  answer: WslGuestWorktrees | null,
  options: Partial<WslMoveDriveWorkspacePorts> = {}
) =>
  readWslMoveDriveWorkspaces(
    {
      savedWorktreeIds: () => Object.keys(session.tabsByWorktree),
      guestWorktrees: async () => answer,
      windowsFolderExists: async () => true,
      ...options
    },
    [APP],
    () => session,
    'Ubuntu',
    []
  )

describe('a move of a project with a workspace on a Windows drive', () => {
  let userDataPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-drive-workspaces-'))
  })
  afterEach(() => {
    resetWslMoveDesktopRewriteStoresForTests()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  it('opens its tabs, details and unsaved edits under the path the host lists', async () => {
    const file = 'C:\\trees\\App-wt\\src\\a.ts'
    const session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [HERE]: [terminal(HERE, 'kept')], [GONE]: [terminal(GONE, 'stale')] },
      activeTabIdByWorktree: { [HERE]: 'kept' },
      openFilesByWorktree: {
        [HERE]: [
          {
            filePath: file,
            relativePath: 'src\\a.ts',
            worktreeId: HERE,
            language: 'typescript',
            dirtyDraftContent: 'unsaved',
            lastKnownDiskSignature: '1-2-3'
          }
        ]
      },
      activeFileIdByWorktree: { [HERE]: file }
    }
    const source = {
      ...getDefaultPersistedState('/tmp'),
      repos: [APP],
      workspaceSession: session,
      worktreeMeta: { [HERE]: { ...DETAILS, displayName: 'My fix' } }
    }
    const planned = planWslMove(
      userDataPath,
      { repos: [APP], folderWorkspaces: [], projectGroups: [] },
      'Ubuntu',
      { repoIds: [], folderWorkspaceIds: [], highestGeneration: 0, repos: [] },
      undefined,
      {},
      await read(session, guest({ '/home/me/app': true, '/mnt/c/trees/App-wt': true }))
    )
    if (planned.outcome !== 'ready') {
      throw new Error(planned.code)
    }
    const { plan } = planned
    const { manifest, blockers, worktrees } = exportWslMoveManifest(
      {
        getRepos: () => [APP],
        getFolderWorkspaces: () => [],
        getProjectGroups: () => [],
        inspectOrcadMigrationSourceDormantState: (from, catalog, environmentId, leaf) =>
          collectOrcadMigrationSourceDormantState(
            source,
            from,
            catalog,
            undefined,
            environmentId,
            leaf
          )
      },
      {
        ...plan,
        migrationId: 'move-1',
        now: () => new Date(0),
        destinationEnvironmentId: 'wsl:Ubuntu'
      }
    )
    expect(blockers).toEqual([])
    expect(worktrees).toContainEqual({ sourceWorktreeId: HERE, destinationWorktreeId: ON_HOST })

    const host = getDefaultPersistedState('/tmp')
    applyPreparedOrcadMigrationDormantState(prepareOrcadMigrationDormantState(manifest, host), host)
    expect(host.worktreeMeta).toMatchObject({ [ON_HOST]: { displayName: 'My fix' } })
    expect(host.workspaceSession).toMatchObject({
      tabsByWorktree: { [ON_HOST]: [{ id: 'kept', startupCwd: '/mnt/c/trees/App-wt' }] },
      activeTabIdByWorktree: { [ON_HOST]: 'kept' }
    })
    // The folder nothing lists stays in this computer's copy.
    expect(Object.keys(host.workspaceSession.tabsByWorktree)).toEqual([ON_HOST])

    journalWslMove({ userDataPath, plan, manifest, destinationName: 'Ubuntu' })
    const [cutover] = listWslMoveCutovers(userDataPath)
    // Version 2 is what v1.4.263 and later read; a higher one costs their users the saved tabs.
    expect(cutover.version).toBe(2)
    let seeded = getDefaultWorkspaceSession()
    applyWslMoveHostSessionSeed(
      {
        getWorkspaceSession: (hostId) => (hostId === 'local' ? session : seeded),
        setWorkspaceSession: (next) => {
          seeded = next
        }
      },
      cutover,
      wslMoveRewriteScope(wslMoveDesktopRewriteContext(userDataPath, cutover)),
      new Set()
    )
    expect(seeded.openFilesByWorktree).toEqual({
      [ON_HOST]: [
        {
          filePath: '/mnt/c/trees/App-wt/src/a.ts',
          relativePath: 'src/a.ts',
          worktreeId: ON_HOST,
          language: 'typescript',
          runtimeEnvironmentId: 'wsl:Ubuntu',
          dirtyDraftContent: 'unsaved',
          lastKnownDiskSignature: '1-2-3'
        }
      ]
    })
  })
})

describe('readWslMoveDriveWorkspaces', () => {
  const tabs = (...ids: string[]) => ({
    tabsByWorktree: Object.fromEntries(ids.map((id) => [id, [terminal(id, id)]]))
  })

  it("follows the distro's own mount point", async () => {
    const project = (
      await read(tabs(HERE), guest({ '/drives/c/trees/App-wt': true }, { C: '/drives/c' }))
    ).get('app')
    expect(project).toMatchObject({
      drives: [{ letter: 'C', share: '\\\\wsl.localhost\\Ubuntu\\drives\\c' }],
      unmovedPaths: []
    })
  })

  it('keeps a project here when its folder has tabs and the distro cannot reach it', async () => {
    const unmounted = guest({ '/mnt/c/trees/App-wt': false }, {})
    expect((await read(tabs(HERE), unmounted)).get('app')).toEqual({
      refusal: { reason: 'outside-workspace-tabs', outsideWorkspaces: ['C:\\trees\\App-wt'] }
    })
    const deleted = { windowsFolderExists: async () => false }
    expect((await read(tabs(HERE), unmounted, deleted)).get('app')).toMatchObject({
      unmovedPaths: ['C:\\trees\\App-wt']
    })
  })

  it('keeps a project here for now when the distro gives no answer', async () => {
    const planned = planWslMove(
      tmpdir(),
      { repos: [APP], folderWorkspaces: [], projectGroups: [] },
      'Ubuntu',
      { repoIds: [], folderWorkspaceIds: [], highestGeneration: 0, repos: [] },
      undefined,
      {},
      await read(tabs(HERE), null)
    )
    expect(planned).toEqual({
      outcome: 'refused',
      code: 'wsl_move_nothing_new',
      refused: [{ kind: 'repo', id: 'app', reason: 'git-unreadable' }]
    })
  })

  it('moves the spelling Orca shows of a folder saved twice', async () => {
    const answer = guest({ '/mnt/c/trees/App-wt': true })
    expect((await read(tabs('app::C:/trees/App-wt', HERE), answer)).get('app')).toMatchObject({
      unmovedPaths: ['C:/trees/App-wt']
    })
  })

  it('reports tabs opened after the check in a folder it never settled', () => {
    const settled = new Map([['app', ['C:\\trees\\App-wt']]])
    expect(hasUnsettledWslMoveDriveTabs(tabs(HERE), [], ['app'], settled)).toBe(false)
    expect(hasUnsettledWslMoveDriveTabs(tabs(HERE, GONE), [], ['app'], settled)).toBe(true)
  })
})
