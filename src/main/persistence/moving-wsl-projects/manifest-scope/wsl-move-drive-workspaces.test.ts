// `C:\trees\app-wt` is `/mnt/c/trees/app-wt` to the host. The first test takes one through the real
// plan, export, journal, host import and desktop seed; the rest pin what stays on this computer.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
import { ownedEditorFileId } from '../../../../shared/workspace-session/workspace-session-pane-ownership'
import { rewriteWslMoveUiRouting } from '../desktop-state/wsl-move-ui-routing-rewrite'
import {
  applyWslMoveHostSessionSeed,
  applyWslMoveSessionFocus
} from '../desktop-state/wsl-move-main-rewrite-stores'
import { wslMoveRewriteScope } from '../desktop-state/wsl-move-rewrite-scope'
import { wslMoveRendererRewriteScope } from '../../../../shared/wsl-move/wsl-move-renderer-rewrite-scope'
import { wslMoveRewriteDrives } from '../../../../shared/wsl-move/wsl-move-cutover'
import { wslMoveFenceFromCutovers } from '../quiescence/wsl-move-fence'
import { journalWslMove, planWslMove } from './wsl-move-delta-plan'
import {
  hasUnsettledWslMoveDriveTabs,
  readWslMoveDriveWorkspaces,
  settledWslMoveDrivePaths,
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
/** An ordinary Windows project inside the moved workspace's folder. */
const WINDOWS: Repo = { ...APP, id: 'win', path: 'C:\\trees\\App-wt\\tool', displayName: 'tool' }
const HERE = 'app::C:\\trees\\App-wt'
/** Added by hand with Git: tabs, but no saved details. */
const BY_HAND = 'app::C:\\trees\\by-hand'
const BY_HAND_ON_HOST = 'app::/mnt/c/trees/by-hand'
const ON_NAS = 'app::\\\\nas\\share\\wt'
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
  options: Partial<WslMoveDriveWorkspacePorts> = {},
  repo = APP
) =>
  readWslMoveDriveWorkspaces(
    {
      savedWorktreeIds: () => Object.keys(session.tabsByWorktree),
      guestWorktrees: async () => answer,
      windowsFolderExists: async () => true,
      ...options
    },
    [repo],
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
    const notes = 'C:\\Users\\me\\notes.txt'
    const windowsId = `win::${WINDOWS.path}`
    const windowsFile = {
      filePath: `${WINDOWS.path}\\b.ts`,
      relativePath: 'b.ts',
      worktreeId: windowsId,
      language: 'typescript',
      dirtyDraftContent: 'theirs'
    }
    const session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        [HERE]: [terminal(HERE, 'kept')],
        [BY_HAND]: [terminal(BY_HAND, 'by-hand')],
        [GONE]: [terminal(GONE, 'stale')],
        [windowsId]: [terminal(windowsId, 'theirs')]
      },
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
          },
          { filePath: notes, relativePath: notes, worktreeId: HERE, language: 'plaintext' }
        ],
        [windowsId]: [windowsFile]
      },
      activeFileIdByWorktree: { [HERE]: file },
      activeWorktreeId: windowsId,
      activeWorkspaceKey: `worktree:${windowsId}`,
      markdownFrontmatterVisible: {
        [ownedEditorFileId(`${WINDOWS.path}\\b.md`, windowsId, null)]: true
      }
    }
    const source = {
      ...getDefaultPersistedState('/tmp'),
      repos: [APP, WINDOWS],
      workspaceSession: session,
      worktreeMeta: { [HERE]: { ...DETAILS, displayName: 'My fix' }, [ON_NAS]: DETAILS }
    }
    const planned = planWslMove(
      userDataPath,
      { repos: [APP, WINDOWS], folderWorkspaces: [], projectGroups: [] },
      'Ubuntu',
      { repoIds: [], folderWorkspaceIds: [], highestGeneration: 0, repos: [] },
      undefined,
      {},
      await read(
        session,
        guest({ '/home/me/app': true, '/mnt/c/trees/App-wt': true, '/mnt/c/trees/by-hand': true }),
        { savedWorktreeIds: () => [...Object.keys(session.tabsByWorktree), ON_NAS] }
      )
    )
    if (planned.outcome !== 'ready') {
      throw new Error(planned.code)
    }
    const { plan } = planned
    expect(plan.repoIds).toEqual(['app'])
    const { manifest, blockers, worktrees } = exportWslMoveManifest(
      {
        getRepos: () => [APP, WINDOWS],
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
    expect(host.worktreeMeta).not.toHaveProperty([ON_NAS])
    expect(host.workspaceSession).toMatchObject({
      tabsByWorktree: { [ON_HOST]: [{ id: 'kept', startupCwd: '/mnt/c/trees/App-wt' }] },
      activeTabIdByWorktree: { [ON_HOST]: 'kept' }
    })
    // The folder nothing lists stays in this computer's copy.
    expect(Object.keys(host.workspaceSession.tabsByWorktree)).toEqual([ON_HOST, BY_HAND_ON_HOST])

    journalWslMove({ userDataPath, plan, manifest, destinationName: 'Ubuntu' })
    const [cutover] = listWslMoveCutovers(userDataPath)
    // A version 2 record tells released builds the whole drive letter is the distro's.
    expect(cutover.version).toBe(1)
    expect(cutover.mappedDrives).toBeUndefined()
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
        },
        // Outside every worktree Git listed: its path stays, as before (relative ones always get `/`).
        {
          filePath: notes,
          relativePath: 'C:/Users/me/notes.txt',
          worktreeId: ON_HOST,
          language: 'plaintext'
        }
      ]
    })

    const scope = wslMoveRewriteScope(wslMoveDesktopRewriteContext(userDataPath, cutover))
    expect(
      applyWslMoveSessionFocus(
        { getWorkspaceSession: () => session, patchWorkspaceSession: () => {} },
        scope
      )
    ).toBe(false)
    const ui = {
      ...getDefaultPersistedState('/tmp').ui,
      lastActiveWorktreeId: windowsId,
      showDotfilesByWorktree: { [windowsId]: true, [HERE]: true },
      explorerDisplayRootByWorktree: { [windowsId]: `${WINDOWS.path}\\src`, [HERE]: file }
    }
    const routed = rewriteWslMoveUiRouting(ui, scope)
    expect(routed).not.toHaveProperty('lastActiveWorktreeId')
    expect(routed.showDotfilesByWorktree).toEqual({
      ...ui.showDotfilesByWorktree,
      [ON_HOST]: true
    })
    expect(routed.explorerDisplayRootByWorktree).toEqual({
      ...ui.explorerDisplayRootByWorktree,
      [ON_HOST]: '/mnt/c/trees/App-wt/src/a.ts'
    })
    expect(seeded.markdownFrontmatterVisible ?? {}).toEqual({})

    // The Windows project is untouched, though its folder is inside the moved one.
    expect(JSON.stringify(manifest)).not.toContain('win::')
    expect(session.openFilesByWorktree?.[windowsId]).toEqual([windowsFile])
    const { hidden, sessionFrozen, fencedRoots } = wslMoveFenceFromCutovers([
      { ...cutover, phase: 'quiesced' }
    ])
    expect([...hidden.repoIds, ...sessionFrozen.repoIds]).toEqual(['app'])
    expect(fencedRoots.every((fenced) => fenced.mappedDrives === undefined)).toBe(true)
    const renderer = wslMoveRendererRewriteScope({
      distro: 'Ubuntu',
      scopeRepoIds: ['app'],
      scopeFolderWorkspaceIds: [],
      destinationHostId: 'runtime:wsl%3AUbuntu',
      destinationEnvironmentId: 'wsl:Ubuntu',
      scopeRootPaths: ['/home/me/app', '/mnt/c/trees/App-wt'],
      mappedDrives: wslMoveRewriteDrives(cutover)
    })
    expect(renderer.hostWorktreeId(HERE)).toBe(ON_HOST)
    expect(renderer.hostWorktreeId(windowsId)).toBeNull()
    expect(renderer.hostPath(notes)).toBeNull()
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
      driveFolders: [
        { letter: 'C', share: '\\\\wsl.localhost\\Ubuntu\\drives\\c', folder: 'C:\\trees\\App-wt' }
      ],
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

  it('moves a plain-folder project, leaving a workspace nobody can open any more', async () => {
    const plain: Repo = { ...APP, kind: 'folder' }
    const project = (await read(tabs(HERE), null, {}, plain)).get('app')
    expect(project).toMatchObject({ driveFolders: [], unmovedPaths: ['C:\\trees\\App-wt'] })
  })

  it('moves the spelling Orca shows of a folder saved twice', async () => {
    const answer = guest({ '/mnt/c/trees/App-wt': true })
    expect((await read(tabs('app::C:/trees/App-wt', HERE), answer)).get('app')).toMatchObject({
      unmovedPaths: ['C:/trees/App-wt']
    })
  })

  it.each(['\\\\nas\\share\\wt', '\\\\wsl.localhost\\Debian\\home\\me\\wt'])(
    'keeps a project here while %s has open tabs, without looking at it',
    async (path) => {
      const id = `app::${path}`
      const look = vi.fn(async () => true)
      const guestWorktrees = vi.fn(async () => null)
      const ports = {
        savedWorktreeIds: () => [id, HERE],
        windowsFolderExists: look,
        guestWorktrees
      }
      expect((await read(tabs(id), null, ports)).get('app')).toEqual({
        refusal: { reason: 'outside-workspace-tabs', outsideWorkspaces: [path] }
      })
      expect([look, guestWorktrees].flatMap((port) => port.mock.calls)).toEqual([])

      const closed = await read(tabs(HERE), guest({ '/mnt/c/trees/App-wt': true }), {
        savedWorktreeIds: () => [id, HERE]
      })
      expect(closed.get('app')).toMatchObject({ unmovedPaths: [path] })
      const settled = settledWslMoveDrivePaths(closed)
      expect(hasUnsettledWslMoveDriveTabs(tabs(id), 'Ubuntu', [], ['app'], settled)).toBe(true)
    }
  )

  it('reports tabs opened after the check in a folder it never settled', () => {
    const settled = new Map([['app', ['C:\\trees\\App-wt']]])
    expect(hasUnsettledWslMoveDriveTabs(tabs(HERE), 'Ubuntu', [], ['app'], settled)).toBe(false)
    expect(hasUnsettledWslMoveDriveTabs(tabs(HERE, GONE), 'Ubuntu', [], ['app'], settled)).toBe(
      true
    )
  })
})
