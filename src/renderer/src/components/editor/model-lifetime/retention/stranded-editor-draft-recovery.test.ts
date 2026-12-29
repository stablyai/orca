import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import {
  runtimeEnvironment,
  runtimeStatusEntry,
  settle
} from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { trackAwaitedServerFrames } from '@/runtime/workspace-layout/server/awaited-server-frames'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { registerSessionWriteFlush } from '@/lib/workspace/persistence/open-draft-save'
import { useAppStore } from '@/store/index'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { getDefaultWorkspaceSession } from '../../../../../../shared/orca-profiles/constants'
import { workspaceIdentityOf } from '../../../../../../shared/window-ownership/window-claims'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { PersistedOpenFile } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import { createWindowOwnershipMoveInRehydrator } from '@/app-shell/window-ownership/window-ownership-move-in-rehydrator'
import {
  claimHostCatalogFence,
  withHostCatalogIdentity
} from '@/store/host-catalog/host-catalog-fence'
import { offerTeamSharing } from '@/runtime/hosts/shared-bot-hosts/team-sharing-offered.test-fixture'
import { worktreeCatalogVersionKey } from '@/store/slices/worktrees/listing/worktree-catalog-version-state'
import {
  reopenClosedUnsavedFiles,
  showClosedUnsavedFilesToast
} from '@/lib/editor/unsaved-files/closed-unsaved-files-toast'
import { applySshManagedServerTransition } from '@/app-shell/ipc-events/direct-ssh/ssh-managed-server-state-effects'
import { untitledFileDeletionsSettled } from '@/store/slices/editor/tabs/untitled-file-cleanup'
import { refreshStartupWorktrees } from '@/startup/startup-worktree-refresh'
import { recoverStrandedEditorDrafts } from './stranded-editor-draft-recovery'

const created = vi.hoisted((): string[] => [])
const origins = vi.hoisted((): (string | undefined)[] => [])
const files = vi.hoisted(() => new Map<string, number>())
const main = vi.hoisted((): { refusals: (() => void)[] | null; onAsked: () => void } => ({
  refusals: null,
  onAsked: () => {}
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: async () => {
    if (!main.refusals) {
      return { ok: true, result: {} }
    }
    await new Promise<void>((resolve) => {
      main.refusals?.push(resolve)
      main.onAsked()
    })
    return { ok: false, code: 'window_not_owned' }
  }
}))
vi.mock('@/lib/editor/file-operations/create-untitled-markdown', () => ({
  createUntitledMarkdownFile: async (
    path: string,
    worktreeId: string,
    _connectionId: unknown,
    _target: unknown,
    options: { operationProvenance: unknown; recoveredDocument: { from?: string } }
  ) => {
    const relativePath = `recovered-${created.length}.ts`
    created.push(path)
    origins.push(options.recoveredDocument.from)
    files.set(`${path}/${relativePath}`, 0)
    return {
      filePath: `${path}/${relativePath}`,
      relativePath,
      worktreeId,
      language: 'typescript',
      isUntitled: true,
      mode: 'edit',
      operationProvenance: options.operationProvenance
    }
  }
}))

const SERVER: ExecutionHostId = 'runtime:server'
const repo = (id: string, executionHostId: ExecutionHostId) => ({
  id,
  path: `/${id}`,
  displayName: id,
  badgeColor: 'blue',
  addedAt: 0,
  executionHostId
})
const draft = (dirtyDraftContent: string, runtimeEnvironmentId?: string): PersistedOpenFile => ({
  filePath: '/old/a.ts',
  relativePath: 'a.ts',
  worktreeId: 'unused',
  language: 'typescript',
  dirtyDraftContent,
  ...(runtimeEnvironmentId ? { runtimeEnvironmentId } : {})
})
const scanned = (repoId: string) => ({
  repoId,
  authoritative: true,
  source: 'git' as const,
  worktrees: []
})
const recovered = () => {
  const { openFiles, editorDrafts } = useAppStore.getState()
  return Object.fromEntries(openFiles.map((file) => [editorDrafts[file.id], file.worktreeId]))
}

beforeEach(() => {
  created.length = 0
  origins.length = 0
  files.clear()
  main.refusals = null
  registerSessionWriteFlush(async () => {})
  vi.stubGlobal('window', {
    api: {
      session: { flush: async () => {} },
      fs: {
        stat: async ({ filePath }: { filePath: string }) => ({ size: files.get(filePath) }),
        deletePath: async ({ targetPath }: { targetPath: string }) => void files.delete(targetPath)
      }
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true
  })
  useAppStore.setState({
    hydrationSucceeded: true,
    workspaceSessionReady: true,
    startupWorktreeRefreshCompleted: true,
    repos: [repo('here', 'local'), repo('there', SERVER)],
    worktreesByRepo: {
      here: ['/main', '/other'].map((path) =>
        makeWorktree({ id: `here::${path}`, repoId: 'here', path, hostId: 'local' })
      ),
      there: [makeWorktree({ id: 'there::/srv', repoId: 'there', path: '/srv', hostId: SERVER })]
    },
    runtimeEnvironments: [runtimeEnvironment('server', 'r1', 1)],
    runtimeEnvironmentCatalogHydrated: true,
    activeWorktreeId: 'here::/main',
    activeWorkspaceExecutionHostId: 'local'
  })
})

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  vi.unstubAllGlobals()
})

it('keeps the text of a project missing from the list at startup out of other projects', async () => {
  useAppStore.setState({
    startupWorktreeRefreshCompleted: false,
    strandedEditorDrafts: { 'late::/late': [draft('late')], 'here::/other': [draft('other')] }
  })
  recoverStrandedEditorDrafts()
  await settle()
  expect(recovered()).toEqual({ other: 'here::/other' })

  const { repos, worktreesByRepo } = useAppStore.getState()
  useAppStore.setState({
    repos: [...repos, repo('late', 'local')],
    worktreesByRepo: {
      ...worktreesByRepo,
      late: [makeWorktree({ id: 'late::/late', repoId: 'late', path: '/late', hostId: 'local' })]
    }
  })
  useAppStore.setState({ startupWorktreeRefreshCompleted: true })
  await settle()
  expect(recovered()).toEqual({ other: 'here::/other', late: 'late::/late' })
})

it('keeps a text without a server until the paired servers listed their projects', async () => {
  connect()
  useAppStore.setState({
    startupWorktreeRefreshCompleted: false,
    startupLocalProjectsRead: true,
    strandedEditorDrafts: { 'moved::/moved': [draft('moved')] }
  })
  recoverStrandedEditorDrafts()
  await settle()
  expect(recovered()).toEqual({})

  useAppStore.setState(({ repos, worktreesByRepo }) => ({
    repos: [...repos, repo('moved', SERVER)],
    worktreesByRepo: {
      ...worktreesByRepo,
      moved: [
        makeWorktree({ id: 'moved::/moved', repoId: 'moved', path: '/moved', hostId: SERVER })
      ]
    }
  }))
  serverListArrives()
  await settle()
  expect(recovered()).toEqual({ moved: 'moved::/moved' })
})

it("keeps the text of an SSH host's project while startup has not read the list again after a move", async () => {
  serverListArrives()
  const read = async () => {}
  Object.assign(window.api, {
    runtimeEnvironments: { list: async () => useAppStore.getState().runtimeEnvironments }
  })
  useAppStore.setState(({ repos }) => ({
    startupWorktreeRefreshCompleted: false,
    startupLocalProjectsRead: true,
    repos: [...repos, repo('stayed', 'ssh:box')],
    fetchRepos: read,
    fetchProjectGroups: read,
    fetchFolderWorkspaces: read,
    refreshRuntimeEnvironmentStatus: async () => true,
    strandedEditorDrafts: { 'stayed::/stayed': [draft('stayed')] }
  }))
  recoverStrandedEditorDrafts()
  const dropped = new Promise<void>((resolve) => {
    onTestFinished(
      useAppStore.subscribe(({ repos }) => {
        if (!repos.some(({ id }) => id === 'stayed')) {
          resolve()
        }
      })
    )
  })
  const managedServer = { kind: 'managed' as const, environmentId: 'server' }
  applySshManagedServerTransition('box', undefined, { managedServer })
  await dropped.then(settle)
  expect(created).toEqual([])
})

it('opens the text of a project that is gone while startup still waits for a host that hangs', async () => {
  serverListArrives()
  useAppStore.setState({
    startupWorktreeRefreshCompleted: false,
    strandedEditorDrafts: {
      'removed::/removed': [draft('removed')],
      'here::/unscanned': [draft('unscanned')],
      'folder:unread': [draft('folder')]
    }
  })
  recoverStrandedEditorDrafts()
  await settle()
  expect(recovered()).toEqual({})

  const hangs = () => new Promise<never>(() => {})
  void refreshStartupWorktrees(
    {
      fetchAllWorktrees: hangs,
      awaitOwnerWorktreeVisibilityDefaultsHydration: hangs,
      fetchReposForAllHosts: async (options) => {
        void options?.onHostLoaded?.('local')
        return hangs()
      },
      fetchFolderWorkspacesForAllHosts: hangs,
      pruneLastVisitedTimestamps: () => {},
      fetchWorktreeLineage: hangs
    },
    () => false
  )
  await settle()
  expect(recovered()).toEqual({ removed: 'here::/main' })

  useAppStore.setState({ detectedWorktreesByRepo: { here: scanned('here') } })
  await settle()
  expect(recovered()).toEqual({ removed: 'here::/main', unscanned: 'here::/main' })
})

it.each([
  ['the active workspace', 'removed::/removed', undefined],
  ['a workspace of its project', 'there::/gone', 'server']
])(
  "opens the text of a gone workspace in %s once that server's first layout is shown",
  async (_name, key, environmentId) => {
    connect()
    serverListArrives()
    const frames = trackAwaitedServerFrames(
      'server',
      () => true,
      () => true
    )
    onTestFinished(frames.close)
    useAppStore.setState({
      detectedWorktreesByRepo: { there: scanned('there') },
      worktreeCatalogAuthorityByRepoHost: {
        [worktreeCatalogVersionKey('there', SERVER)]: { executionHostId: SERVER }
      },
      activeWorktreeId: 'there::/srv',
      activeWorkspaceExecutionHostId: SERVER,
      strandedEditorDrafts: { [key]: [draft('typed', environmentId)] }
    })
    recoverStrandedEditorDrafts()
    await settle()
    expect(created).toEqual([])

    frames.noteDrawn(['there::/srv'])
    await settle()
    expect(recovered()).toEqual({ typed: 'there::/srv' })
  }
)

it('opens recovered text in its own workspace, in the active one when that is gone, and on a server once it is connected', async () => {
  useAppStore.setState({
    strandedEditorDrafts: {
      'here::/other': [draft('other')],
      'here::/gone': [draft('gone')],
      'there::/srv': [draft('server', 'server')]
    }
  })
  recoverStrandedEditorDrafts()
  await vi.waitFor(() =>
    expect(Object.keys(useAppStore.getState().strandedEditorDrafts)).toEqual(['there::/srv'])
  )
  expect(recovered()).toEqual({ other: 'here::/other', gone: 'here::/main' })

  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([['server', runtimeStatusEntry('r1', false)]])
  })
  await vi.waitFor(() => expect(useAppStore.getState().strandedEditorDrafts).toEqual({}))
  expect(recovered()).toMatchObject({ server: 'there::/srv' })
  expect(created).toEqual(['/other', '/main', '/srv'])
})

const connect = () =>
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([['server', runtimeStatusEntry('r1', false)]])
  })
const noServerRows = {
  worktreesByRepo: {
    here: [makeWorktree({ id: 'here::/main', repoId: 'here', path: '/main', hostId: 'local' })]
  }
}
const serverListArrives = () =>
  useAppStore.setState(({ repoCatalogByHost }) => ({
    repoCatalogByHost: withHostCatalogIdentity(
      repoCatalogByHost,
      SERVER,
      claimHostCatalogFence(useAppStore.getState, 'repos', {
        kind: 'environment',
        environmentId: 'server'
      })
    )
  }))

it('keeps the text of a server until that server is connected and has listed its projects', async () => {
  useAppStore.setState({
    repos: [repo('here', 'local')],
    ...noServerRows,
    strandedEditorDrafts: {
      'there::/srv': [draft('server text', 'server')],
      'left::/srv': [draft('project gone', 'server')]
    }
  })
  recoverStrandedEditorDrafts()
  serverListArrives()
  await settle()
  expect(created).toEqual([])

  useAppStore.setState({ repoCatalogByHost: {} })
  connect()
  await settle()
  expect(created).toEqual([])

  useAppStore.setState(({ repos }) => ({ repos: [...repos, repo('there', SERVER)] }))
  await settle()
  expect(created).toEqual([])
  serverListArrives()
  await vi.waitFor(() => expect(recovered()).toEqual({ 'project gone': 'here::/main' }))
  await settle()
  expect(created).toEqual(['/main'])

  useAppStore.setState(({ worktreesByRepo }) => ({
    worktreesByRepo: {
      ...worktreesByRepo,
      there: [makeWorktree({ id: 'there::/srv', repoId: 'there', path: '/srv', hostId: SERVER })]
    }
  }))
  await vi.waitFor(() => expect(useAppStore.getState().strandedEditorDrafts).toEqual({}))
  expect(recovered()).toMatchObject({ 'server text': 'there::/srv' })
})

it('opens the text of a removed server in the active workspace, even when another host lists its workspace', async () => {
  useAppStore.setState({
    repos: [repo('here', 'local'), repo('there', 'local')],
    ...noServerRows,
    runtimeEnvironments: [],
    runtimeEnvironmentCatalogSettled: true,
    strandedEditorDrafts: { 'there::/srv': [draft('left behind', 'server')] }
  })
  recoverStrandedEditorDrafts()
  await settle()
  // A shared agent's host is on no server list, so the text waits until the shares are known.
  expect(created).toEqual([])
  await offerTeamSharing()
  await vi.waitFor(() => expect(recovered()).toEqual({ 'left behind': 'here::/main' }))
})

it('opens the text of a gone workspace in another one of its project before the active one, and names where it is from', async () => {
  useAppStore.setState(({ repos }) => ({
    repos: [...repos, repo('else', 'local')],
    worktreesByRepo: {
      here: [
        makeWorktree({ id: 'here::/side', repoId: 'here', path: '/side', hostId: 'local' }),
        makeWorktree({
          id: 'here::/main',
          repoId: 'here',
          path: '/main',
          hostId: 'local',
          isMainWorktree: true
        })
      ],
      there: [
        makeWorktree({ id: 'there::/twin', repoId: 'there', path: '/twin', hostId: 'local' }),
        makeWorktree({ id: 'there::/srv', repoId: 'there', path: '/srv', hostId: SERVER })
      ],
      else: [makeWorktree({ id: 'else::/open', repoId: 'else', path: '/open', hostId: 'local' })]
    },
    activeWorktreeId: 'else::/open',
    strandedEditorDrafts: {
      'here::/gone': [draft('gone')],
      'there::/left': [draft('gone on the server', 'server')],
      'removed::/work/docs': [draft('no project')]
    }
  }))
  recoverStrandedEditorDrafts()
  await vi.waitFor(() =>
    expect(Object.keys(useAppStore.getState().strandedEditorDrafts)).toEqual(['there::/left'])
  )
  expect(recovered()).toEqual({ gone: 'here::/main', 'no project': 'else::/open' })
  expect(origins).toEqual(['gone', 'docs'])

  connect()
  serverListArrives()
  await settle()
  expect(created).toHaveLength(2)
  useAppStore.setState({
    detectedWorktreesByRepo: {
      there: { repoId: 'there', authoritative: true, source: 'git', worktrees: [] }
    },
    worktreeCatalogAuthorityByRepoHost: {
      [worktreeCatalogVersionKey('there', SERVER)]: {
        executionHostId: SERVER
      }
    }
  })
  await vi.waitFor(() => expect(useAppStore.getState().strandedEditorDrafts).toEqual({}))
  expect(recovered()).toMatchObject({ 'gone on the server': 'there::/srv' })
  expect(origins).toEqual(['gone', 'docs', 'left'])
})

const recoverGone = async (
  rows: Worktree[],
  activeWorktreeId = 'else::/open'
): Promise<Record<string, string>> => {
  useAppStore.setState({
    openFiles: [],
    editorDrafts: {},
    worktreesByRepo: {
      here: rows,
      else: [makeWorktree({ id: 'else::/open', repoId: 'else', path: '/open', hostId: 'local' })]
    },
    activeWorktreeId,
    strandedEditorDrafts: { 'here::/gone': [draft('gone')] }
  })
  recoverStrandedEditorDrafts()
  await vi.waitFor(() => expect(useAppStore.getState().strandedEditorDrafts).toEqual({}))
  return recovered()
}
const hereRow = (path: string, fields: Partial<Worktree> = {}) =>
  makeWorktree({ id: `here::${path}`, repoId: 'here', path, hostId: 'local', ...fields })

it('opens the text of a gone workspace in none of its project that is archived, a bare repository or on another host', async () => {
  const bare = hereRow('/bare', { isMainWorktree: true, isBare: true })
  expect(
    await recoverGone([bare, hereRow('/old', { isArchived: true }), hereRow('/side')])
  ).toEqual({ gone: 'here::/side' })
  expect(await recoverGone([hereRow('/main'), hereRow('/main', { hostId: SERVER })])).toEqual({
    gone: 'else::/open'
  })
})

it('opens the text of a gone workspace at once, and once only, when the rest of its project is out of reach', async () => {
  const BOX: ExecutionHostId = 'ssh:box'
  useAppStore.setState({ repos: [repo('here', BOX), repo('else', 'local')] })
  expect(await recoverGone([hereRow('/main', { hostId: BOX })])).toEqual({ gone: 'else::/open' })
  expect(origins).toEqual(['here'])
  useAppStore.setState({
    sshConnectionStates: new Map([
      [
        'box',
        {
          targetId: 'box',
          status: 'connected',
          error: null,
          reconnectAttempt: 0,
          connectionGeneration: 1
        }
      ]
    ])
  })
  await settle()
  expect(created).toEqual(['/open'])

  useAppStore.setState({ repos: [repo('here', SERVER), repo('else', 'local')] })
  expect(await recoverGone([hereRow('/main', { hostId: SERVER })])).toEqual({ gone: 'else::/open' })
  connect()
  await settle()
  expect(created).toEqual(['/open', '/open'])
})

it('opens the text of a gone workspace only in a workspace this window shows', async () => {
  const other = {
    claims: [],
    ownerByWorkspace: { [workspaceIdentityOf('local', 'here::/side')]: 'w2' }
  }
  setWindowOwnershipSnapshot(other)
  expect(await recoverGone([hereRow('/side'), hereRow('/last')])).toEqual({ gone: 'here::/last' })
})

it('opens the text of a gone workspace in the active one of its project before the main checkout', async () => {
  const rows = [hereRow('/main', { isMainWorktree: true }), hereRow('/side')]
  expect(await recoverGone(rows, 'here::/side')).toEqual({ gone: 'here::/side' })
})

it('waits for a list that is still loading', async () => {
  useAppStore.setState(({ worktreesByRepo }) => ({
    worktreesByRepo: { here: [], there: worktreesByRepo.there },
    activeWorktreeId: 'there::/srv',
    activeWorkspaceExecutionHostId: SERVER,
    strandedEditorDrafts: { 'here::/other': [draft('early')] }
  }))
  connect()
  recoverStrandedEditorDrafts()
  await settle()
  expect(created).toEqual([])
  useAppStore.setState(({ worktreesByRepo }) => ({
    worktreesByRepo: {
      ...worktreesByRepo,
      here: [makeWorktree({ id: 'here::/other', repoId: 'here', path: '/other', hostId: 'local' })]
    }
  }))
  await vi.waitFor(() => expect(recovered()).toEqual({ early: 'here::/other' }))
})

const besideItsFile = {
  ...draft(''),
  dirtyDraftContent: undefined,
  strandedDrafts: [draft('waiting')]
}
it.each([
  ['a waiting text once, saved beside its file while nothing runs', [], besideItsFile, true],
  [
    'a waiting text once, saved beside its file while a terminal runs',
    ['pty'],
    besideItsFile,
    true
  ],
  ['a waiting text once, saved alone while a terminal runs', ['pty'], draft('waiting'), true],
  ['no copy of a text its own tab holds', ['pty'], draft('typed in a tab'), false]
])(
  'opens in a second window that reads its workspace again at startup %s',
  async (_, ptyIds, savedFile, isWaiting) => {
    const ws = 'here::/other'
    useAppStore.setState({
      workspaceSessionReady: false,
      tabsByWorktree: { [ws]: [makeTab({ id: 'term', worktreeId: ws })] },
      ptyIdsByTabId: { term: ptyIds }
    })
    const saved = () => ({
      ...getDefaultWorkspaceSession(),
      openFilesByWorktree: {
        [ws]: [savedFile]
      }
    })
    Object.assign(window.api, { ownership: { windowKey: 'win-2' } })
    const getSession = vi.fn(async () => saved())
    const rehydrator = createWindowOwnershipMoveInRehydrator({
      store: useAppStore,
      getSession,
      acknowledged: { forget: () => {} },
      onResumeAfterHold: () => {},
      runHydration: (apply) => apply()
    })
    setWindowOwnershipSnapshot(
      { claims: [], ownerByWorkspace: { [workspaceIdentityOf('local', ws)]: 'win-2' } },
      { hydrated: true }
    )
    // Without an active workspace an earlier test's subscription does not open it first.
    useAppStore.setState({ activeWorktreeId: null })
    useAppStore.setState({ strandedEditorDrafts: isWaiting ? { [ws]: [draft('waiting')] } : {} })
    recoverStrandedEditorDrafts()
    useAppStore.setState({ activeWorktreeId: 'here::/main' })
    await settle()
    useAppStore.setState({ workspaceSessionReady: true })
    await vi.waitFor(() => expect(getSession).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(useAppStore.getState().strandedEditorDrafts).toEqual({}))
    await settle()
    rehydrator.dispose()
    expect(created).toEqual(isWaiting ? ['/other'] : [])
    expect(recovered()).toMatchObject(isWaiting ? { waiting: ws } : {})
  }
)

const mainIsAsked = (refusals: (() => void)[]): Promise<void> =>
  new Promise((resolve) => {
    main.onAsked = resolve
    if (refusals.length > 0) {
      resolve()
    }
  })

const nextRefusal = async (refusals: (() => void)[]): Promise<void> => {
  await mainIsAsked(refusals)
  await settle()
  refusals.shift()?.()
  await settle()
}

it('keeps a refused text for another try, and no empty file of the tries', async () => {
  const refusals: (() => void)[] = []
  main.refusals = refusals
  const text = draft('kept')
  recoverStrandedEditorDrafts()
  useAppStore.setState({ strandedEditorDrafts: { 'here::/other': [text] } })
  await nextRefusal(refusals)
  for (const activeWorktreeId of ['here::/other', 'here::/main']) {
    useAppStore.setState({ activeWorktreeId })
    await nextRefusal(refusals)
  }
  useAppStore.setState(({ worktreesByRepo }) => ({ worktreesByRepo: { ...worktreesByRepo } }))
  await settle()
  expect(created).toHaveLength(3)
  expect(useAppStore.getState().strandedEditorDrafts).toEqual({ 'here::/other': [text] })
  await untitledFileDeletionsSettled()
  expect([...files.keys()]).toEqual([])
})

it('counts a file whose tab was refused as not reopened', async () => {
  const refusals: (() => void)[] = []
  main.refusals = refusals
  const file = { fileId: 'gone', filePath: '/gone/a.ts', content: 'text' }
  const failed = reopenClosedUnsavedFiles([file])
  await nextRefusal(refusals)
  expect(await failed).toEqual([file])
})

it('tells main which text the notice of a missing workspace reopened', async () => {
  const save = vi.fn(async () => {})
  Object.assign(window.api.session, { savePureClientDesktopOverlay: save })
  const warning = vi.spyOn(toast, 'warning').mockReturnValue('notice')
  const dismiss = vi.spyOn(toast, 'dismiss').mockReturnValue('notice')
  const file = { fileId: 'gone', filePath: '/old/a.ts', content: 'text' }
  showClosedUnsavedFilesToast([{ ...file, draft: draft('text', 'server') }], 'gone', 0)
  const action = warning.mock.calls[0]?.[1]?.action
  if (!action || typeof action !== 'object' || !('onClick' in action)) {
    throw new Error('The notice has no Reopen')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the action only calls preventDefault
  action.onClick({ preventDefault: () => {} } as Parameters<typeof action.onClick>[0])
  await vi.waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      'server',
      expect.objectContaining({ draftsRecovered: { 'unused\0/old/a.ts': ['text'] } })
    )
  )
  await vi.waitFor(() => expect(dismiss).toHaveBeenCalled())
  warning.mockRestore()
  dismiss.mockRestore()
})

it('leaves a refused try its file once something else wrote to it', async () => {
  const refusals: (() => void)[] = []
  main.refusals = refusals
  recoverStrandedEditorDrafts()
  useAppStore.setState({ strandedEditorDrafts: { 'here::/other': [draft('kept')] } })
  await mainIsAsked(refusals)
  files.set('/other/recovered-0.ts', 12)
  await nextRefusal(refusals)
  await untitledFileDeletionsSettled()
  expect([...files.keys()]).toEqual(['/other/recovered-0.ts'])
})

it('leaves the text to the window that took the workspace, and once it is back opens only what is still saved', async () => {
  const ws = 'there::/srv'
  const ownedBy = (ownerByWorkspace: Record<string, string>) =>
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace }, { hydrated: true })
  const readSaved = (drafts: PersistedOpenFile[]) =>
    useAppStore.getState().hydrateEditorSession(
      {
        ...getDefaultWorkspaceSession(),
        openFilesByWorktree: {
          [ws]: [{ ...draft('', 'server'), dirtyDraftContent: undefined, strandedDrafts: drafts }]
        }
      },
      { replaceWorkspaceKeys: [ws], preserveActiveSelection: true }
    )
  recoverStrandedEditorDrafts()
  useAppStore.setState({ strandedEditorDrafts: { [ws]: [draft('old', 'server')] } })
  ownedBy({ [workspaceIdentityOf(SERVER, ws)]: 'win-2' })
  readSaved([draft('read meanwhile', 'server')])
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([['server', runtimeStatusEntry('r1', false)]])
  })
  await settle()
  expect(created).toEqual([])
  ownedBy({})
  await settle()
  expect(created).toEqual([])

  readSaved([])
  expect(useAppStore.getState().strandedEditorDrafts).toEqual({})

  readSaved([draft('still saved', 'server')])
  await vi.waitFor(() => expect(useAppStore.getState().strandedEditorDrafts).toEqual({}))
  expect(recovered()).toMatchObject({ 'still saved': ws })
  expect(created).toEqual(['/srv'])
})

it('opens no copy of a text that the tab of its file shows by now', async () => {
  // Set aside at start; then the server's layout brought the tab with the same stored text.
  const text = draft('server', 'server')
  connect()
  useAppStore.setState({
    openFiles: [{ ...text, id: 'tab', worktreeId: 'there::/srv', mode: 'edit', isDirty: true }],
    editorDrafts: { tab: 'server' },
    strandedEditorDrafts: { 'there::/srv': [text, draft('another', 'server')] }
  })
  recoverStrandedEditorDrafts()
  await vi.waitFor(() => expect(useAppStore.getState().strandedEditorDrafts).toEqual({}))
  const { openFiles, editorDrafts } = useAppStore.getState()
  expect(openFiles.map((file) => editorDrafts[file.id])).toEqual(['server', 'another'])
})

it.each([
  ['another file', { filePath: '/old/b.ts', relativePath: 'b.ts' }],
  ['the file in another workspace', { worktreeId: 'here::/other' }],
  ['a read-only file', { readOnly: true }],
  ['a diff', { mode: 'diff' as const, diffSource: 'unstaged' as const }],
  ['a file without unsaved edits', { isDirty: false }]
])('opens the copy when the tab with the same text is of %s', async (_, tab) => {
  const text = draft('server', 'server')
  connect()
  useAppStore.setState({
    openFiles: [
      { ...text, id: 'tab', worktreeId: 'there::/srv', mode: 'edit', isDirty: true, ...tab }
    ],
    editorDrafts: { tab: 'server' },
    strandedEditorDrafts: { 'there::/srv': [text] }
  })
  recoverStrandedEditorDrafts()
  await vi.waitFor(() => expect(useAppStore.getState().strandedEditorDrafts).toEqual({}))
  const { openFiles, editorDrafts } = useAppStore.getState()
  expect(openFiles.slice(1).map((file) => editorDrafts[file.id])).toEqual(['server'])
})

it('opens a text once when its list is read again while it opens', async () => {
  const text = draft('typed')
  useAppStore.setState({ strandedEditorDrafts: { 'here::/other': [text] } })
  recoverStrandedEditorDrafts()
  useAppStore.setState({ strandedEditorDrafts: { 'here::/other': [{ ...text }] } })
  await vi.waitFor(() => expect(useAppStore.getState().strandedEditorDrafts).toEqual({}))
  await vi.dynamicImportSettled()
  expect(created).toEqual(['/other'])
})

it('recovers a moved text whose workspace has no tabs on its server, once the server showed its layouts', async () => {
  const hasTabs = (key: string): boolean => key === 'there::/listed'
  const frames = trackAwaitedServerFrames('server', hasTabs, hasTabs)
  onTestFinished(frames.close)
  const hidden = (id: string, worktreeId: string) => ({
    ...draft(id, 'server'),
    id,
    worktreeId,
    mode: 'edit' as const,
    isDirty: true,
    fromProjectMove: true as const
  })
  connect()
  useAppStore.setState({
    openFiles: [hidden('unlisted', 'there::/srv'), hidden('listed', 'there::/listed')],
    editorDrafts: { unlisted: 'typed in unlisted', listed: 'typed in listed' }
  })
  recoverStrandedEditorDrafts()
  await vi.dynamicImportSettled()
  expect(created).toEqual([])

  frames.noteDrawn([])
  await vi.waitFor(() => expect(created).toEqual(['/srv']))
  await vi.waitFor(() => expect(useAppStore.getState().strandedEditorDrafts).toEqual({}))
  expect(recovered()).toMatchObject({ 'typed in unlisted': 'there::/srv' })
  const openIds = useAppStore.getState().openFiles.map(({ id }) => id)
  expect(openIds.filter((id) => ['listed', 'unlisted'].includes(id))).toEqual(['listed'])
})

const twinOfServerWorkspace = () =>
  useAppStore.setState(({ repos, worktreesByRepo }) => ({
    repos: [...repos, { ...repo('there', 'ssh:box'), connectionId: 'box' }],
    worktreesByRepo: {
      ...worktreesByRepo,
      there: [
        ...worktreesByRepo.there!,
        makeWorktree({ id: 'there::/srv', repoId: 'there', path: '/srv', hostId: 'ssh:box' })
      ]
    }
  }))
const select = (activeWorktreeId: string, activeWorkspaceExecutionHostId: ExecutionHostId) =>
  useAppStore.setState({ activeWorktreeId, activeWorkspaceExecutionHostId })

const removeTwin = () =>
  useAppStore.setState(({ repos, worktreesByRepo }) => ({
    repos: repos.filter((row) => row.executionHostId !== 'ssh:box'),
    worktreesByRepo: {
      ...worktreesByRepo,
      there: worktreesByRepo.there!.filter((row) => row.hostId !== 'ssh:box')
    }
  }))

it.each([
  ["the server's copy is selected", () => select('there::/srv', SERVER)],
  ['the other copy is gone', removeTwin]
])(
  "keeps a server's text from another host's copy of its workspace until %s",
  async (_, settles) => {
    twinOfServerWorkspace()
    connect()
    useAppStore.setState({ strandedEditorDrafts: { 'there::/srv': [draft('server', 'server')] } })
    recoverStrandedEditorDrafts()
    select('there::/srv', 'ssh:box')
    await settle()
    select('here::/main', 'local')
    await settle()
    expect(created).toEqual([])

    settles()
    await vi.waitFor(() => expect(useAppStore.getState().strandedEditorDrafts).toEqual({}))
    expect(recovered()).toEqual({ server: 'there::/srv' })
  }
)

it("keeps a server's text when another host's copy is selected while its file is made", async () => {
  twinOfServerWorkspace()
  connect()
  select('there::/srv', SERVER)
  const reopening = reopenClosedUnsavedFiles(
    [
      {
        fileId: 'a',
        filePath: '/old/a.ts',
        content: 'server',
        workspace: { worktreeId: 'there::/srv', executionHostId: SERVER }
      }
    ],
    { asDirtyDrafts: true }
  )
  select('there::/srv', 'ssh:box')
  expect(await reopening).toHaveLength(1)
  expect(created).toHaveLength(1)
  expect(recovered()).toEqual({})
})
