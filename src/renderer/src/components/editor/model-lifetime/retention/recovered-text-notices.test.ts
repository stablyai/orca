import { toast, type ExternalToast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  runtimeEnvironment,
  runtimeStatusEntry,
  settle
} from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { trackAwaitedServerFrames } from '@/runtime/workspace-layout/server/awaited-server-frames'
import {
  isAutomaticWorkspaceOpen,
  runAsAutomaticWorkspaceOpen
} from '@/lib/workspace/activation/automatic-workspace-open'
import { signalWorkspaceActivation } from '@/lib/workspace/activation/workspace-activation-signal'
import { registerSessionWriteFlush } from '@/lib/workspace/persistence/open-draft-save'
import { offerTeamSharing } from '@/runtime/hosts/shared-bot-hosts/team-sharing-offered.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { WslHostStatus } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import { recoverStrandedEditorDrafts } from './stranded-editor-draft-recovery'

const disk = vi.hoisted(() => ({
  created: new Array<string>(),
  refuses: false,
  beforeCreate: (): void => {}
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: async () => ({ ok: true, result: {} })
}))
vi.mock('@/lib/editor/file-operations/create-untitled-markdown', () => ({
  createUntitledMarkdownFile: async (
    path: string,
    worktreeId: string,
    _connectionId: unknown,
    _target: unknown,
    options: { operationProvenance: unknown; recoveredDocument: { from?: string } }
  ) => {
    disk.beforeCreate()
    if (disk.refuses) {
      throw new Error('out of reach')
    }
    const relativePath = `recovered-${disk.created.length}.ts`
    disk.created.push(`${path} from ${options.recoveredDocument.from}`)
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
const notices = new Map<unknown, ExternalToast & { title: unknown }>()
const forgotten = vi.fn(async () => {})

const text = (worktreeId: string, name: string): PersistedOpenFile => ({
  filePath: `/docs/${name}`,
  relativePath: name,
  worktreeId,
  language: 'typescript',
  dirtyDraftContent: `text of ${name}`,
  ...(worktreeId.startsWith('here') ? {} : { runtimeEnvironmentId: 'server' })
})

function start(...texts: PersistedOpenFile[]): void {
  const project = (id: string, executionHostId: ExecutionHostId) => ({
    id,
    path: `/${id}`,
    displayName: id,
    badgeColor: 'blue',
    addedAt: 0,
    executionHostId
  })
  const workspace = (repoId: string, path: string, hostId: ExecutionHostId) =>
    makeWorktree({ id: `${repoId}::${path}`, repoId, path, hostId, displayName: path.slice(1) })
  useAppStore.setState({
    refreshGitHubForWorktreeIfStale: () => {},
    hydrationSucceeded: true,
    workspaceSessionReady: true,
    repos: [project('here', 'local'), project('there', SERVER), project('far', SERVER)],
    worktreesByRepo: {
      here: [workspace('here', '/main', 'local'), workspace('here', '/other', 'local')],
      there: [workspace('there', '/srv', SERVER)],
      far: [workspace('far', '/far', SERVER)]
    },
    runtimeEnvironments: [runtimeEnvironment('server', 'r1', 1)],
    runtimeEnvironmentCatalogHydrated: true,
    runtimeStatusByEnvironmentId: new Map([['server', runtimeStatusEntry('r1', true, true)]]),
    activeWorktreeId: 'here::/main',
    activeWorkspaceExecutionHostId: 'local',
    strandedEditorDrafts: Object.fromEntries(
      texts.map(({ worktreeId }) => [
        worktreeId,
        texts.filter((other) => other.worktreeId === worktreeId)
      ])
    )
  })
  recoverStrandedEditorDrafts()
}

const showWorkspace = (worktreeId: string, hostId: ExecutionHostId): void => {
  useAppStore.setState({ activeWorktreeId: worktreeId, activeWorkspaceExecutionHostId: hostId })
  signalWorkspaceActivation(worktreeId)
}
let serverFrames: ReturnType<typeof trackAwaitedServerFrames> | undefined
/** Back, and its own layout has brought no tab with a waiting text. */
const connect = () => {
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([['server', runtimeStatusEntry('r1', true)]])
  })
  serverFrames = trackAwaitedServerFrames(
    'server',
    () => false,
    () => true
  )
  serverFrames.noteDrawn([])
}
const shown = () => [...notices.values()]
const click = (notice: ExternalToast): void => {
  const { onClick } = Object.assign({ onClick: () => {} }, notice.action)
  Reflect.apply(onClick, undefined, [{ preventDefault() {} }])
}

beforeEach(() => {
  disk.created.length = 0
  disk.refuses = false
  disk.beforeCreate = () => {}
  notices.clear()
  forgotten.mockClear()
  registerSessionWriteFlush(async () => {})
  vi.spyOn(toast, 'warning').mockImplementation((title, options) => {
    notices.set(options?.id, { ...options, title })
    return 'notice'
  })
  vi.spyOn(toast, 'message').mockImplementation((title, options) => {
    notices.set(title, { ...options, title })
    return 'notice'
  })
  vi.spyOn(toast, 'dismiss').mockImplementation((id = '') => {
    notices.delete(id)
    return id
  })
  vi.spyOn(toast, 'error').mockReturnValue('error')
  vi.stubGlobal('window', {
    api: { session: { flush: async () => {}, savePureClientDesktopOverlay: forgotten }, fs: {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true
  })
})

afterEach(() => {
  serverFrames?.close()
  serverFrames = undefined
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('mentions a waiting text only when the user opens its project while the server is off, until closed', async () => {
  start(text('far::/far', 'a.ts'))
  runAsAutomaticWorkspaceOpen(() => showWorkspace('far::/far', SERVER))
  showWorkspace('there::/srv', SERVER)
  expect(shown()).toEqual([])

  showWorkspace('far::/far', SERVER)
  expect(shown()).toHaveLength(1)
  expect(shown()[0].action).toBeUndefined()
  showWorkspace('here::/main', 'local')
  expect(shown()).toHaveLength(1)
  expect(shown()[0].action).toBeDefined()
  showWorkspace('here::/main', 'ssh:off')
  expect(shown()[0].action).toBeUndefined()

  const [notice] = shown()
  notices.clear()
  notice.onDismiss?.({ id: 'closed' })
  showWorkspace('far::/far', SERVER)
  expect(shown()).toEqual([])
})

it('waits for the word on a distro, and withdraws the notice once the text opens', async () => {
  start(text('there::/srv', 'a.ts'))
  const environment = runtimeEnvironment('server', 'r1', 1)
  const status = (state: WslHostStatus['state']) =>
    useAppStore.setState({
      wslHostStatuses: {
        server: { environmentId: 'server', distro: 'Ubuntu', state, detail: null }
      }
    })
  useAppStore.setState({
    settings: getDefaultSettings('/home'),
    runtimeEnvironments: [
      {
        ...environment,
        orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 6768, remotePort: 6768 }
      }
    ]
  })
  showWorkspace('there::/srv', SERVER)
  status('connecting')
  expect(shown()).toEqual([])
  status('distro-stopped')
  expect(shown()).toHaveLength(1)
  expect(disk.created).toEqual([])

  connect()
  expect(shown()).toEqual([])
  await vi.waitFor(() => expect(disk.created).toEqual(['/srv from undefined']))
})

it.each([
  ['after', '/main from there'],
  ['while', '/srv from undefined']
])(
  'opens a waiting text only once when its server comes back %s it opens here',
  async (when, second) => {
    start(text('there::/srv', 'a.ts'), text('there::/srv', 'b.ts'))
    showWorkspace('there::/srv', SERVER)
    showWorkspace('here::/main', 'local')
    if (when === 'while') {
      disk.beforeCreate = connect
    }
    click(shown()[0])
    await vi.waitFor(() => expect(shown()).toEqual([]))
    connect()
    await settle()
    expect(disk.created).toEqual(['/main from there', second])
    expect(useAppStore.getState().strandedEditorDrafts).toEqual({})
    expect(forgotten.mock.calls).toMatchObject([
      [
        'server',
        {
          draftsRecovered: {
            'there::/srv\0/docs/a.ts': ['text of a.ts'],
            'there::/srv\0/docs/b.ts': ['text of b.ts']
          }
        }
      ]
    ])
  }
)

it('keeps a waiting text and its notice when it cannot open here', async () => {
  start(text('there::/srv', 'a.ts'))
  showWorkspace('there::/srv', SERVER)
  showWorkspace('here::/main', 'local')
  disk.refuses = true
  click(shown()[0])
  await vi.waitFor(() => expect(toast.error).toHaveBeenCalled())
  await settle()
  expect(shown()).toHaveLength(1)
  disk.refuses = false
  connect()
  await vi.waitFor(() => expect(disk.created).toEqual(['/srv from undefined']))
})

it('withdraws the notice of a removed server, whose text opens in the active workspace', async () => {
  await offerTeamSharing()
  start(text('there::/srv', 'a.ts'))
  showWorkspace('there::/srv', SERVER)
  showWorkspace('here::/main', 'local')
  expect(shown()).toHaveLength(1)
  useAppStore.setState({ runtimeEnvironments: [], runtimeEnvironmentCatalogSettled: true })
  expect(shown()).toEqual([])
})

it('says where a text opened out of view, and shows it without starting a stopped distro', async () => {
  start(text('here::/main', 'seen.ts'), text('here::/other', 'a.ts'), text('there::/srv', 'b.ts'))
  await vi.waitFor(() => expect(shown()).toHaveLength(1))
  expect(shown()[0]).toMatchObject({
    title: 'Recovered unsaved text from other',
    description: 'Opened in other: recovered-1.ts'
  })
  const switches: [string | null, boolean][] = []
  const stop = useAppStore.subscribe(({ activeWorktreeId }, { activeWorktreeId: previous }) => {
    if (activeWorktreeId !== previous) {
      switches.push([activeWorktreeId, isAutomaticWorkspaceOpen()])
    }
  })
  click(shown()[0])
  stop()
  expect(switches).toEqual([['here::/other', true]])
  connect()
  await vi.waitFor(() => expect(shown()).toHaveLength(2))
  expect(shown()[1].title).toBe('Recovered unsaved text from srv')
})
