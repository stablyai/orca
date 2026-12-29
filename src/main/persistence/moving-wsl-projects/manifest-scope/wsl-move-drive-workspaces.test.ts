// `C:\trees\app-wt` is `/mnt/c/trees/app-wt` to the host. The first test takes one through the real
// plan, export, journal, host import and desktop seed; the rest pin what stays on this computer.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getDefaultPersistedState,
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '#shared/orca-profiles/constants'
import type { Repo } from '#shared/repository/repo-types'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { WORKTREE_META_PERSISTED_DEFAULTS } from '#shared/worktree/metadata/meta-persisted-defaults'
import { closeTestStores, createStore, testState } from '../../persistence-test-harness'
import { tabGroup, unifiedTab } from '../../__fixtures__/wsl-mover/wsl-mover-profile-rows'
import {
  applyPreparedOrcadMigrationDormantState,
  prepareOrcadMigrationDormantState
} from '../../migrating-orcad-catalog/destination/orcad-dormant-state-records'
import { collectOrcadMigrationSourceDormantState } from '../../migrating-orcad-catalog/source/dormancy/orcad-source-dormant-state'
import {
  listWslMoveCutovers,
  removeCommittedWslMoveCutover,
  writeWslMoveCutover
} from '../cutover-recovery/wsl-move-cutover-journal'
import { wslMoveDesktopRewriteContext } from '../desktop-state/wsl-move-rewrite-step'
import { resetWslMoveDesktopRewriteStoresForTests } from '../desktop-state/wsl-move-desktop-rewrite-stores'
import { ownedEditorFileId } from '#shared/workspace-session/workspace-session-pane-ownership'
import { rewriteWslMoveUiRouting } from '../desktop-state/wsl-move-ui-routing-rewrite'
import {
  applyWslMoveHostSessionSeed,
  applyWslMoveSessionFocus
} from '../desktop-state/wsl-move-main-rewrite-stores'
import { wslMoveRewriteScope } from '../desktop-state/wsl-move-rewrite-scope'
import { wslMoveRendererRewriteScope } from '#shared/wsl-move/wsl-move-renderer-rewrite-scope'
import { WSL_MOVE_CUTOVER_PHASES, wslMoveRewriteDrives } from '#shared/wsl-move/wsl-move-cutover'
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
/** Folders the host can't open, which Git no longer lists. */
const ON_NAS = 'app::\\\\nas\\share\\wt'
const ON_DEBIAN = 'app::\\\\wsl.localhost\\Debian\\home\\me\\wt'
const GONE = 'app::C:\\trees\\gone'
const ON_HOST = 'app::/mnt/c/trees/App-wt'
/** The same folder as HERE, as the startup re-key spelled it. */
const SLASHED = 'app::C:/trees/App-wt'
/** Another folder: the drive's parent is case-sensitive. */
const OTHER_CASE = 'app::C:\\trees\\app-wt'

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
    const unsavedAt = (worktreeId: string) => ({
      ...windowsFile,
      filePath: `${worktreeId.slice('app::'.length)}\\b.ts`,
      worktreeId,
      dirtyDraftContent: 'stays here'
    })
    const session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        [HERE]: [terminal(HERE, 'kept')],
        [BY_HAND]: [terminal(BY_HAND, 'by-hand')],
        [GONE]: [terminal(GONE, 'stale')],
        [ON_NAS]: [terminal(ON_NAS, 'nas')],
        [ON_DEBIAN]: [terminal(ON_DEBIAN, 'debian')],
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
        [ON_NAS]: [unsavedAt(ON_NAS)],
        [ON_DEBIAN]: [unsavedAt(ON_DEBIAN)],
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
        guest({ '/home/me/app': true, '/mnt/c/trees/App-wt': true, '/mnt/c/trees/by-hand': true })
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
        getSettings: () => getDefaultSettings('/home/dev'),
        parts: {
          orcadSourceExport: {
            inspectOrcadMigrationSourceDormantState: (from, catalog, environmentId, leaf) =>
              collectOrcadMigrationSourceDormantState(
                source,
                from,
                catalog,
                undefined,
                environmentId,
                leaf
              )
          }
        }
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
    expect(JSON.stringify(manifest)).not.toMatch(/nas|Debian|stays here/)
    // The folders nothing lists stay in this computer's copy.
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
        parts: {
          sessionSnapshots: {
            setWorkspaceSession: (next) => {
              seeded = next
            }
          }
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
        {
          getWorkspaceSession: () => session,
          parts: { sessionSnapshots: { patchWorkspaceSession: () => {} } }
        },
        scope
      )
    ).toBe(false)
    const ui = {
      ...getDefaultPersistedState('/tmp').ui,
      lastActiveWorktreeId: windowsId,
      showDotfilesByWorktree: { [windowsId]: true, [HERE]: true },
      explorerDisplayRootByWorktree: { [windowsId]: `${WINDOWS.path}\\src`, [HERE]: file },
      activityInboxHiddenSources: ['repo:app', `workspace:${HERE}`, 'repo:win', 'session:leaf']
    }
    const routed = rewriteWslMoveUiRouting(ui, scope)
    expect(routed).not.toHaveProperty('lastActiveWorktreeId')
    expect(routed.showDotfilesByWorktree).toEqual({
      ...ui.showDotfilesByWorktree,
      [ON_HOST]: true
    })
    expect(routed.activityInboxHiddenSources).toEqual([
      'repo:runtime:wsl%3AUbuntu\0app',
      `workspace:runtime:wsl%3AUbuntu\0${ON_HOST}`,
      'repo:win',
      'session:leaf'
    ])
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

describe('a move of a Windows-drive workspace saved under both slashes', () => {
  let store: ReturnType<typeof createStore>
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'wsl-move-drive-spellings-'))
    store = createStore()
    store.addRepo(APP)
    store.parts.sessionSnapshots.setWorkspaceSession(session)
  })
  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  const file = (worktreeId: string, name: string, draft?: string) => ({
    filePath: `${worktreeId.slice('app::'.length)}/${name}`,
    relativePath: name,
    worktreeId,
    language: 'typescript',
    ...(draft === undefined ? {} : { dirtyDraftContent: draft })
  })
  const chat = (worktreeId: string, groupId: string, sessionId: string): Tab => ({
    ...unifiedTab(`chat-tab-${sessionId}`, worktreeId, groupId),
    contentType: 'agent-session',
    entityId: sessionId
  })

  // The hidden spelling comes first everywhere, so nothing wins by its place alone.
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    activeWorktreeId: SLASHED,
    tabsByWorktree: {
      [SLASHED]: [terminal(SLASHED, 'both'), terminal(SLASHED, 'hidden')],
      [HERE]: [terminal(HERE, 'both'), terminal(HERE, 'left'), terminal(HERE, 'right')],
      [OTHER_CASE]: [terminal(OTHER_CASE, 'other')]
    },
    unifiedTabs: {
      [SLASHED]: [
        unifiedTab('both', SLASHED, 'g3'),
        unifiedTab('hidden', SLASHED, 'g3'),
        chat(SLASHED, 'g3', 'chat-both'),
        chat(SLASHED, 'g3', 'chat-hidden')
      ],
      [HERE]: [
        unifiedTab('both', HERE, 'g1'),
        unifiedTab('left', HERE, 'g1'),
        chat(HERE, 'g1', 'chat-both'),
        unifiedTab('right', HERE, 'g2')
      ]
    },
    tabGroups: {
      [SLASHED]: [
        tabGroup('g3', SLASHED, ['both', 'hidden', 'chat-tab-chat-both', 'chat-tab-chat-hidden'])
      ],
      [HERE]: [
        tabGroup('g1', HERE, ['both', 'left', 'chat-tab-chat-both']),
        tabGroup('g2', HERE, ['right'])
      ]
    },
    tabGroupLayouts: {
      [SLASHED]: { type: 'leaf', groupId: 'g3' },
      [HERE]: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: 'g1' },
        second: { type: 'leaf', groupId: 'g2' }
      }
    },
    activeTabIdByWorktree: { [SLASHED]: 'hidden', [HERE]: 'left' },
    openFilesByWorktree: {
      [SLASHED]: [file(SLASHED, 'a.ts', 'hidden edit'), file(SLASHED, 'b.ts', 'only edit')],
      [HERE]: [file(HERE, 'a.ts', 'visible edit')]
    }
  }

  async function move() {
    const planned = planWslMove(
      testState.dir,
      { repos: [APP], folderWorkspaces: [], projectGroups: [] },
      'Ubuntu',
      { repoIds: [], folderWorkspaceIds: [], highestGeneration: 0, repos: [] },
      undefined,
      {},
      await read(
        session,
        guest({ '/home/me/app': true, '/mnt/c/trees/App-wt': true, '/mnt/c/trees/app-wt': true })
      )
    )
    if (planned.outcome !== 'ready') {
      throw new Error(planned.code)
    }
    const { plan } = planned
    const exported = exportWslMoveManifest(store, {
      ...plan,
      migrationId: 'move-1',
      now: () => new Date(0),
      destinationEnvironmentId: 'wsl:Ubuntu'
    })
    expect(exported.blockers).toEqual([])
    // Unsaved text stays on this computer until the desktop hands it over.
    expect(JSON.stringify(exported.manifest)).not.toMatch(/dirtyDraftContent|strandedDrafts/)
    const host = getDefaultPersistedState('/tmp')
    applyPreparedOrcadMigrationDormantState(
      prepareOrcadMigrationDormantState(exported.manifest, host),
      host
    )
    return { plan, exported, host: host.workspaceSession }
  }

  async function moveAndSeed() {
    const { plan, exported } = await move()
    journalWslMove({
      userDataPath: testState.dir,
      plan,
      manifest: exported.manifest,
      destinationName: 'Ubuntu'
    })
    const [cutover] = listWslMoveCutovers(testState.dir)
    const scope = wslMoveRewriteScope(wslMoveDesktopRewriteContext(testState.dir, cutover))
    let seeded = getDefaultWorkspaceSession()
    applyWslMoveHostSessionSeed(
      {
        getWorkspaceSession: (hostId) =>
          hostId === 'local' ? store.getWorkspaceSession() : seeded,
        parts: {
          sessionSnapshots: {
            setWorkspaceSession: (next) => {
              seeded = next
            }
          }
        }
      },
      cutover,
      scope,
      new Set()
    )
    return { cutover, scope, seeded }
  }

  /** Each file's text, then the further ones it carries. */
  const textsOnHost = (seeded: WorkspaceSessionState) =>
    seeded.openFilesByWorktree?.[ON_HOST].map((row) => [
      row.filePath,
      row.dirtyDraftContent,
      ...(row.strandedDrafts ?? []).map((text) => text.dirtyDraftContent)
    ])

  it('gives the host every tab once, in the layout the user saw', async () => {
    const { host } = await move()
    const ids = Object.entries(host.tabsByWorktree).map(([id, rows]) => [
      id,
      rows.map((tab) => tab.id)
    ])
    expect(Object.fromEntries(ids)).toEqual({
      [ON_HOST]: ['both', 'left', 'right', 'hidden'],
      'app::/mnt/c/trees/app-wt': ['other']
    })
    expect(host.tabGroups?.[ON_HOST].map((group) => [group.id, group.tabOrder])).toEqual([
      ['g1', ['both', 'left', 'hidden']],
      ['g2', ['right']]
    ])
    expect(host.tabGroupLayouts?.[ON_HOST]).toMatchObject({ type: 'split' })
    expect(host.activeTabIdByWorktree).toEqual({ [ON_HOST]: 'left' })
  })

  it('counts a chat open under both once, and sleeps the terminals of either', async () => {
    const { exported } = await move()
    expect(exported.chatCount).toBe(2)
    expect(exported.worktrees).toEqual(
      expect.arrayContaining([
        { sourceWorktreeId: HERE, destinationWorktreeId: ON_HOST },
        { sourceWorktreeId: SLASHED, destinationWorktreeId: ON_HOST }
      ])
    )
  })

  it("shows the host the unsaved edits and focus of either, and undo keeps this computer's", async () => {
    const before = structuredClone(store.getWorkspaceSession())
    const { cutover, scope, seeded } = await moveAndSeed()
    expect(textsOnHost(seeded)).toEqual([
      ['/mnt/c/trees/App-wt/a.ts', 'visible edit', 'hidden edit'],
      ['/mnt/c/trees/App-wt/b.ts', 'only edit']
    ])
    const focus = vi.fn()
    applyWslMoveSessionFocus(
      {
        getWorkspaceSession: () => before,
        parts: { sessionSnapshots: { patchWorkspaceSession: focus } }
      },
      scope
    )
    expect(focus).toHaveBeenCalledWith(
      { activeWorkspaceExecutionHostId: 'runtime:wsl%3AUbuntu', activeWorktreeId: ON_HOST },
      'local'
    )

    for (const phase of WSL_MOVE_CUTOVER_PHASES.slice(
      WSL_MOVE_CUTOVER_PHASES.indexOf(cutover.phase) + 1,
      WSL_MOVE_CUTOVER_PHASES.indexOf('client-rewritten')
    )) {
      writeWslMoveCutover(testState.dir, { ...cutover, phase })
    }
    removeCommittedWslMoveCutover(testState.dir, cutover.migrationId)
    expect(store.getWorkspaceSession()).toEqual(before)
    expect((await move()).host.tabsByWorktree[ON_HOST]).toHaveLength(4)
  })

  it('opens a file saved under both slashes once, on the edit the user saw, with the other beside it', async () => {
    const twice = (draft: string, separator: string) => ({
      ...file(HERE, 'a.ts', draft),
      filePath: `C:${separator}trees${separator}App-wt${separator}a.ts`
    })
    const files = [twice('older edit', '/'), twice('edit on screen', '\\')]
    store.parts.sessionSnapshots.setWorkspaceSession({
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: { [HERE]: [terminal(HERE, 'left')] },
      openFilesByWorktree: { [HERE]: files },
      activeFileIdByWorktree: { [HERE]: files[1].filePath }
    })
    const { seeded } = await moveAndSeed()
    expect(textsOnHost(seeded)).toEqual([
      ['/mnt/c/trees/App-wt/a.ts', 'edit on screen', 'older edit']
    ])
    expect(store.getWorkspaceSession().openFilesByWorktree?.[HERE]).toEqual(files)
  })
})

describe('readWslMoveDriveWorkspaces', () => {
  const tabs = (...ids: string[]) => ({
    tabsByWorktree: Object.fromEntries(ids.map((id) => [id, [terminal(id, id)]]))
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
      refused: [{ kind: 'repo', id: 'app', reason: 'git-unreadable' }],
      heldByHost: []
    })
  })

  it('moves every spelling of a folder, naming the one Orca shows', async () => {
    const share = 'app::\\\\wsl.localhost\\Ubuntu\\mnt\\c\\trees\\App-wt'
    const project = (
      await read(tabs(SLASHED, share, HERE), guest({ '/mnt/c/trees/App-wt': true }))
    ).get('app')
    expect(project).toMatchObject({
      driveFolders: [{ folder: 'C:\\trees\\App-wt' }],
      unmovedPaths: []
    })
  })

  it.each([ON_NAS, ON_DEBIAN])('moves a project without looking at its open %s', async (id) => {
    const look = vi.fn(async () => true)
    const guestWorktrees = vi.fn(async () => null)
    const planned = await read(tabs(id), null, { windowsFolderExists: look, guestWorktrees })

    expect(planned.get('app')).toMatchObject({ unmovedPaths: [id.slice('app::'.length)] })
    expect([look, guestWorktrees].flatMap((port) => port.mock.calls)).toEqual([])
    const settled = settledWslMoveDrivePaths(planned)
    expect(hasUnsettledWslMoveDriveTabs(tabs(id), 'Ubuntu', [], ['app'], settled)).toBe(false)
    // First opened after the plan, which left out no such path: the move starts over.
    expect(hasUnsettledWslMoveDriveTabs(tabs(id), 'Ubuntu', [], ['app'])).toBe(true)
  })

  it('settles open tabs on a share next to a workspace on a Windows drive', async () => {
    const open = tabs(HERE, ON_NAS)
    const workspaces = await read(open, guest({ '/mnt/c/trees/App-wt': true }))

    expect(workspaces.get('app')).toMatchObject({ unmovedPaths: ['\\\\nas\\share\\wt'] })
    const settled = settledWslMoveDrivePaths(workspaces)
    expect(hasUnsettledWslMoveDriveTabs(open, 'Ubuntu', [], ['app'], settled)).toBe(false)
  })

  it('offers the host folder of a project its tabs on an unreachable drive keep here', async () => {
    const planned = planWslMove(
      tmpdir(),
      { repos: [APP], folderWorkspaces: [], projectGroups: [] },
      'Ubuntu',
      { repoIds: [], folderWorkspaceIds: [], highestGeneration: 0, repos: [] },
      undefined,
      {},
      await read(tabs(HERE), guest({ '/mnt/c/trees/App-wt': false }, {}))
    )
    expect(planned).toMatchObject({
      refused: [{ id: 'app', reason: 'outside-workspace-tabs', hostPath: '/home/me/app' }]
    })
  })
})
