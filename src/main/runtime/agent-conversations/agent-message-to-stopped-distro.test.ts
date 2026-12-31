import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AutomationRunEvent } from '#shared/automation-event-triggers'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import type * as DistroCatalog from '../../wsl/discovery/distro-catalog'
import type * as DriveLocality from '../../wsl/filesystem/wsl-drive-project-drive-locality'
import type * as NewDriveDefault from '../../wsl/filesystem/wsl-drive-project-new-default'
import type * as WorkingDirectoryValidation from '../../providers/working-directory/validation'
import { resolveRunningWslDistros } from '../../wsl/discovery/wsl-running-distro-cache'
import { AutomationService } from '../../automations/automation-service'
import type { EventStartGate } from '../../automations/automation-trigger-runs'
import { AGENT_HOME, bot, storeWith } from '../../automations/automation-launch.test-fixture'
import { RpcDispatcher } from '../rpc/dispatcher'
import type { OrchestrationSessionCaller } from '../orchestration/addressing/orchestration-caller-identity'
import { mintAgentSessionOperationId } from '../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'
import { AGENT_LAUNCH_METHODS } from '../rpc/methods/agent-launch/agent-launch'
import { AUTOMATION_METHODS } from '../rpc/methods/automations/automations'
import { REPO_METHODS } from '../rpc/methods/projects/repo'
import { TERMINAL_LIFECYCLE_METHODS } from '../rpc/methods/terminal/terminal-lifecycle-methods'
import { WORKTREE_METHODS } from '../rpc/methods/workspaces/worktree'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'
import { CHAT } from './agent-conversation-send-wait-turns.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))
const list = vi.hoisted(() => vi.fn(async (): Promise<string[]> => []))
vi.mock('../../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (options: object) => resolveRunningWslDistros(list, options)
}))
const drive = vi.hoisted(() => ({
  hostsOn: vi.fn(() => false),
  lookUp: vi.fn(async (_letter: string) => 'unknown')
}))
// The workspaces on C: exist only in these tests.
vi.mock('../../providers/working-directory/validation', async (importOriginal) => ({
  ...(await importOriginal<typeof WorkingDirectoryValidation>()),
  validateWorkingDirectoryAsync: async () => undefined
}))
vi.mock('../../wsl/filesystem/wsl-drive-project-new-default', async (importOriginal) => ({
  ...(await importOriginal<typeof NewDriveDefault>()),
  wslHostsTakeNewWork: drive.hostsOn
}))
vi.mock('../../wsl/filesystem/wsl-drive-project-drive-locality', async (importOriginal) => ({
  ...(await importOriginal<typeof DriveLocality>()),
  freshDriveLocality: drive.lookUp
}))

const FLOATING = `id:${FLOATING_TERMINAL_WORKTREE_ID}`
const ADDRESS = `orca_session_id:${CHAT}`
const REQUEST = '0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e'
const { platform } = process
const h = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: platform })
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  h.cleanup()
  await closeTestStores()
  if (testState.dir) {
    rmSync(testState.dir, { recursive: true, force: true })
    testState.dir = ''
  }
  vi.restoreAllMocks()
})

async function chatIn(distro: string) {
  const current = await createQueuedMessageTestRig({
    sessionId: CHAT,
    // The agent runs on the Windows side, in a folder of the distro.
    location: {
      ...HOST_TEST_LOCATION,
      workspaceId: `repo::\\\\wsl.localhost\\${distro}\\home\\dev\\repo`
    }
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  await current.store.setSessionTabVisibility(CHAT, true)
  const state = h.setup()
  vi.spyOn(state.runtime.parts.bots.records, 'list').mockReturnValue([])
  vi.spyOn(state.runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
    undefined
  )
  list.mockReset().mockResolvedValue([])
  drive.hostsOn.mockReset().mockReturnValue(false)
  Object.defineProperty(process, 'platform', { value: 'win32' })
  return { ...state, rig: current }
}

it('refuses an agent’s send to a stopped distro, and the same request goes through once it runs', async () => {
  const { runtime, rig: current } = await chatIn('agent-send')
  const dispatcher = new RpcDispatcher({ runtime, methods: AGENT_CONVERSATION_METHODS })
  const send = () =>
    dispatcher.dispatch({
      id: 'rpc',
      authToken: 'test-token',
      method: 'agent.send',
      params: { id: ADDRESS, text: 'hello' },
      orchestrationRequestId: REQUEST,
      orchestrationCompatibilityEvidence: { agentSessionId: '22222222-2222-4222-8222-222222222222' }
    })

  expect(await send()).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining('WSL distro agent-send, which is not running') }
  })
  expect(current.dispatch).not.toHaveBeenCalled()

  // The user starts it, and nothing in Orca notices before the retry.
  list.mockResolvedValue(['agent-send'])
  expect(await send()).toMatchObject({ ok: true, result: { status: 'accepted' } })
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(1))
})

it('sends a person’s message to a stopped distro', async () => {
  const { runtime, rig: current } = await chatIn('person-send')
  const dispatcher = new RpcDispatcher({ runtime, methods: AGENT_CONVERSATION_METHODS })
  const answer = await dispatcher.dispatch({
    id: 'rpc',
    authToken: 'test-token',
    method: 'agent.send',
    params: { id: ADDRESS, text: 'hello' },
    orchestrationRequestId: REQUEST
  })
  expect(answer).toMatchObject({ ok: true, result: { status: 'accepted' } })
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(1))
})

it('keeps a Task ready when its chat’s distro is stopped', async () => {
  const { db, ctx, rig: current } = await chatIn('agent-dispatch')
  const task = db.tasks.createTask({ spec: 'inspect a file' })
  const dispatch = () =>
    h.call('orchestration.dispatch', { task: task.id, to: ADDRESS, inject: true }, ctx)

  await expect(dispatch()).rejects.toThrow('WSL distro agent-dispatch, which is not running')
  expect(db.tasks.getTask(task.id)?.status).toBe('ready')
  expect(current.dispatch).not.toHaveBeenCalled()

  list.mockResolvedValue(['agent-dispatch'])
  const dispatched = dispatch()
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(1))
  await current.settleAccepted(current.dispatch.mock.calls[0]![0].clientMessageId, 'item-1')
  await dispatched
  expect(db.tasks.getTask(task.id)?.status).toBe('dispatched')
})

const agentCaller: OrchestrationSessionCaller = {
  sessionId: CHAT,
  orcaSessionId: CHAT,
  address: ADDRESS,
  terminalHandle: null,
  paneKey: null,
  workspaceId: HOST_TEST_LOCATION.workspaceId
}

function placeIn(
  distro: string,
  runtime: Awaited<ReturnType<typeof chatIn>>['runtime'],
  saved: object = {}
) {
  const path = `\\\\wsl.localhost\\${distro}\\home\\dev\\repo`
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields.
  const place = { id: `repo::${path}`, repoId: 'repo', path } as never
  vi.spyOn(runtime, 'showRepo').mockResolvedValue(place)
  vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields.
    {
      getSettings: () => ({ workspaceDir: 'C:\\work' }),
      getProjects: () => [],
      getRepos: () => [],
      getFolderWorkspaces: () => [{ id: 'folder', projectGroupId: 'group', folderPath: path }],
      getProjectGroups: () => [{ id: 'group', name: 'group', parentPath: 'C:\\group' }],
      ...saved
    } as never
  )
  vi.spyOn(runtime.parts.catalog, 'resolveGitWorktreeSelector').mockResolvedValue(place)
  return { worktree: `id:repo::${path}` }
}

function floatingIn(distro: string, runtime: Awaited<ReturnType<typeof chatIn>>['runtime']) {
  vi.spyOn(runtime.parts.catalog, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
    id: FLOATING_TERMINAL_WORKTREE_ID,
    path: `\\\\wsl.localhost\\${distro}\\home\\dev\\floating`,
    connectionId: null,
    repo: null,
    folderWorkspace: null
  })
}

it.each([
  { worktree: 'existing', distro: 'worker-existing' },
  { worktree: 'floating', distro: 'worker-floating' },
  { worktree: 'new-top-level', distro: 'worker-new' }
])('starts no agent’s worker in a stopped distro ($worktree worktree)', async (target) => {
  const { db, ctx, runtime } = await chatIn(target.distro)
  const { worktree } = placeIn(target.distro, runtime)
  if (target.worktree === 'floating') {
    floatingIn(target.distro, runtime)
  }
  const create = vi.spyOn(runtime.parts.workspaceCreation, 'createManagedWorktree')
  const run = db.runs.createRun({
    objective: 'Work',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: CHAT
  })
  const task = db.tasks.createTask({ spec: 'inspect a file', runId: run.id })
  const start = h.call(
    'orchestration.workerStart',
    {
      run: run.id,
      task: task.id,
      from: ADDRESS,
      agent: 'codex',
      ...(target.worktree === 'new-top-level'
        ? { worktree: target.worktree, repo: 'id:repo' }
        : { worktree: target.worktree === 'floating' ? FLOATING : worktree })
    },
    { ...ctx, orchestrationCaller: agentCaller }
  )
  await expect(start).rejects.toThrow(`WSL distro ${target.distro}, which is not running`)
  expect(db.tasks.getTask(task.id)?.status).toBe('ready')
  expect(create).not.toHaveBeenCalled()
})

it.each([
  { method: 'worktree.create', distro: 'create-worktree', params: { repo: 'id:repo', name: 'x' } },
  { method: 'terminal.create', distro: 'create-terminal', params: {} },
  {
    method: 'agent.launch',
    distro: 'launch-new',
    params: {
      agent: 'codex',
      target: { kind: 'create-worktree', create: { repo: 'id:repo', name: 'x' } }
    }
  },
  { method: 'agent.launch', distro: 'launch-existing', params: { agent: 'codex' } },
  {
    method: 'repo.add',
    distro: 'add-folder',
    params: { path: '\\\\?\\UNC\\wsl.localhost\\add-folder\\home\\dev\\other' }
  },
  {
    method: 'projectHostSetup.setupExistingFolder',
    distro: 'add-setup',
    params: { projectId: 'p', hostId: 'local', path: '\\\\wsl$\\add-setup\\home\\dev\\other' }
  },
  {
    method: 'projectHostSetup.clone',
    distro: 'add-clone',
    params: {
      projectId: 'p',
      hostId: 'local',
      url: 'https://example.com/a/b.git',
      destination: '\\\\wsl.localhost\\add-clone\\home\\dev'
    }
  },
  {
    method: 'repo.add',
    distro: 'worktree-folder',
    params: { path: 'C:\\code\\proj' },
    saved: {
      getSettings: () => ({ workspaceDir: '\\\\wsl.localhost\\worktree-folder\\home\\dev\\work' })
    }
  },
  {
    method: 'repo.add',
    distro: 'default-runtime',
    params: { path: 'C:\\code\\proj' },
    saved: {
      getSettings: () => ({
        workspaceDir: 'C:\\work',
        localWindowsRuntimeDefault: { kind: 'wsl', distro: 'default-runtime' }
      })
    }
  },
  {
    method: 'projectHostSetup.setupExistingFolder',
    distro: 'project-runtime',
    params: { projectId: 'p', hostId: 'local', path: 'C:\\code\\proj' },
    saved: {
      getProjects: () => [
        {
          id: 'p',
          sourceRepoIds: ['other'],
          localWindowsRuntimePreference: { kind: 'wsl', distro: 'project-runtime' }
        }
      ]
    }
  },
  // The clone is saved under its own remote's project first, whatever project is named.
  {
    method: 'projectHostSetup.clone',
    distro: 'clone-default',
    params: {
      projectId: 'p',
      hostId: 'local',
      url: 'https://example.com/fork/app.git',
      destination: 'C:\\code'
    },
    saved: {
      getSettings: () => ({
        workspaceDir: 'C:\\work',
        localWindowsRuntimeDefault: { kind: 'wsl', distro: 'clone-default' }
      }),
      getProjects: () => [
        {
          id: 'p',
          sourceRepoIds: ['other'],
          localWindowsRuntimePreference: { kind: 'windows-host' }
        }
      ]
    }
  },
  {
    method: 'projectHostSetup.clone',
    distro: 'clone-remote',
    params: {
      projectId: 'p',
      hostId: 'local',
      url: 'git@github.com:fork/app.git',
      destination: 'C:\\code'
    },
    saved: {
      getSettings: () => ({ workspaceDir: 'C:\\work' }),
      getProjects: () => [
        {
          id: 'github:fork/app',
          sourceRepoIds: ['other'],
          localWindowsRuntimePreference: { kind: 'wsl', distro: 'clone-remote' }
        }
      ]
    }
  },
  ...[
    { distro: 'source-share', url: '\\\\wsl.localhost\\source-share\\home\\dev\\app' },
    { distro: 'source-slashes', url: '//wsl$/source-slashes/home/dev/app' },
    { distro: 'source-file', url: 'file://wsl.localhost/source-file/home/dev/app' },
    { distro: 'source-file-4', url: 'file:////wsl.localhost/source%2Dfile-4/home/dev/app' }
  ].map(({ distro, url }) => ({
    method: 'projectHostSetup.clone',
    distro,
    params: { projectId: 'p', hostId: 'local', url, destination: 'C:\\code' }
  })),
  { method: 'worktree.rm', distro: 'remove-worktree', params: {} },
  {
    method: 'folderWorkspace.delete',
    distro: 'archive-folder',
    params: { folderWorkspaceId: 'folder', runHooks: true }
  },
  { method: 'automation.runNow', distro: 'run-automation', params: {} },
  {
    method: 'automation.runNow',
    distro: 'run-new-workspace',
    params: {},
    projectPath: 'C:\\code\\proj',
    workspaceDir: '\\\\wsl.localhost\\run-new-workspace\\home\\dev\\work'
  },
  {
    method: 'agent.launch',
    distro: 'launch-floating',
    params: { agent: 'codex', target: { kind: 'existing', worktree: FLOATING } }
  }
])('refuses an agent’s $method in a stopped distro before any effect ($distro)', async (target) => {
  const { runtime } = await chatIn(target.distro)
  const { worktree } = placeIn(target.distro, runtime, 'saved' in target ? target.saved : {})
  const path = worktree.slice('id:repo::'.length)
  const { workspaceCreation, launches, host, window, workspaces } = runtime.parts
  vi.spyOn(workspaces, 'resolveWorktreeRemovalTarget').mockResolvedValue({
    id: worktree.slice('id:'.length),
    repoId: 'repo',
    path
  })
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-stopped-distro-test-'))
  const store = createStore()
  store.addRepo({
    id: 'repo',
    path: target.projectPath ?? path,
    displayName: 'repo',
    badgeColor: '#fff',
    addedAt: 1
  })
  if (target.workspaceDir) {
    store.updateSettings({ workspaceDir: target.workspaceDir })
  }
  const automation = store.createAutomation({
    name: 'Check',
    prompt: 'Check',
    agentId: 'claude',
    projectId: 'repo',
    workspaceMode: 'new_per_run',
    timezone: 'UTC',
    rrule: 'FREQ=DAILY',
    dtstart: HOST_TEST_NOW
  })
  vi.spyOn(runtime.parts.commands.automations, 'show').mockReturnValue(automation)
  const automations = new AutomationService(store)
  runtime.parts.commands.automations.setService(automations)
  if (target.distro === 'launch-floating') {
    floatingIn(target.distro, runtime)
  }
  // The first thing each command does.
  const effects = [
    vi.spyOn(workspaceCreation, 'createManagedWorktree'),
    vi.spyOn(launches, 'createTerminal'),
    vi.spyOn(host, 'openAgentSessionRecordStore'),
    vi.spyOn(window, 'publishAgentLaunchTab'),
    vi.spyOn(runtime, 'addRepo'),
    vi.spyOn(runtime, 'setupProjectExistingFolder'),
    vi.spyOn(runtime, 'setupProjectClone'),
    vi.spyOn(workspaces, 'removeManagedWorktree'),
    vi.spyOn(runtime, 'deleteFolderWorkspace'),
    vi.spyOn(automations, 'runNow')
  ].map((effect) => effect.mockRejectedValue(new Error('reached')))
  const call = (agentSessionId?: string) =>
    new RpcDispatcher({
      runtime,
      methods: [
        ...WORKTREE_METHODS,
        ...TERMINAL_LIFECYCLE_METHODS,
        ...AGENT_LAUNCH_METHODS,
        ...REPO_METHODS,
        ...AUTOMATION_METHODS
      ]
    }).dispatch({
      id: 'rpc',
      authToken: 'test-token',
      method: target.method,
      params: {
        ...(target.method === 'terminal.create' || target.method === 'worktree.rm'
          ? { worktree }
          : {}),
        ...(target.method === 'agent.launch'
          ? {
              target: { kind: 'existing', worktree },
              operationId: mintAgentSessionOperationId(HOST_TEST_NOW)
            }
          : {}),
        ...target.params,
        ...(target.method === 'automation.runNow' ? { id: automation.id } : {})
      },
      ...(agentSessionId ? { orchestrationCompatibilityEvidence: { agentSessionId } } : {})
    })

  expect(await call(CHAT)).toMatchObject({
    ok: false,
    error: {
      message: expect.stringContaining(`WSL distro ${target.distro}, which is not running`),
      data: { effectsApplied: false }
    }
  })
  expect(effects.some((effect) => effect.mock.calls.length > 0)).toBe(false)

  // The same command typed by a person goes on to its first effect.
  await call()
  expect(effects.some((effect) => effect.mock.calls.length > 0)).toBe(true)
})

it('creates an agent’s worktree in an SSH project whatever the local workspace folder is', async () => {
  const { runtime } = await chatIn('ssh-create')
  placeIn('ssh-create', runtime)
  vi.spyOn(runtime, 'showRepo').mockResolvedValue({
    id: 'repo',
    path: '\\\\wsl.localhost\\ssh-create\\srv\\repo',
    displayName: 'repo',
    badgeColor: '#fff',
    addedAt: 1,
    executionHostId: 'ssh:box'
  })
  const create = vi
    .spyOn(runtime.parts.workspaceCreation, 'createManagedWorktree')
    .mockRejectedValue(new Error('reached'))
  await new RpcDispatcher({ runtime, methods: WORKTREE_METHODS }).dispatch({
    id: 'rpc',
    authToken: 'test-token',
    method: 'worktree.create',
    params: { repo: 'id:repo', name: 'x' },
    orchestrationCompatibilityEvidence: { agentSessionId: CHAT }
  })
  expect(create).toHaveBeenCalledTimes(1)
})

const folderWorkspaceOn = (folderPath: string): FolderWorkspace => ({
  id: 'f1',
  projectGroupId: 'g1',
  name: 'Work',
  folderPath,
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1,
  createdAt: 1,
  updatedAt: 1
})

it.each([
  { workspace: 'floating', distro: 'shell-floating' },
  { workspace: 'folder', distro: 'shell-folder' }
])(
  'refuses an agent’s launch in a $workspace workspace on C: whose default shell is in a stopped distro',
  async (target) => {
    const { runtime } = await chatIn(target.distro)
    vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields.
      {
        getSettings: () => ({
          terminalWindowsShell: 'wsl.exe',
          terminalWindowsWslDistro: target.distro
        }),
        getProjects: () => [],
        getRepos: () => []
      } as never
    )
    const id = target.workspace === 'floating' ? FLOATING_TERMINAL_WORKTREE_ID : 'folder:f1'
    vi.spyOn(runtime.parts.catalog, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id,
      path: 'C:\\work',
      connectionId: null,
      repo: null,
      folderWorkspace: target.workspace === 'floating' ? null : folderWorkspaceOn('C:\\work')
    })
    const showTab = vi.spyOn(runtime.parts.window, 'publishAgentLaunchTab')
    const record = vi
      .spyOn(runtime.parts.host, 'openAgentSessionRecordStore')
      .mockRejectedValue(new Error('reached'))
    const operationId = mintAgentSessionOperationId(HOST_TEST_NOW)
    const launch = () =>
      new RpcDispatcher({ runtime, methods: AGENT_LAUNCH_METHODS }).dispatch({
        id: 'rpc',
        authToken: 'test-token',
        method: 'agent.launchReplay',
        params: {
          agent: 'codex',
          surface: 'terminal',
          target: { kind: 'existing', worktree: `id:${id}` },
          operationId
        },
        orchestrationCompatibilityEvidence: { agentSessionId: CHAT }
      })

    expect(await launch()).toMatchObject({
      ok: false,
      error: {
        code: 'wsl_distro_stopped',
        message: expect.stringContaining(`WSL distro ${target.distro}, which is not running`)
      }
    })
    expect(showTab).not.toHaveBeenCalled()
    expect(record).not.toHaveBeenCalled()

    // The same operation once the user started it.
    list.mockResolvedValue([target.distro])
    await launch()
    expect(record).toHaveBeenCalled()
  }
)

it.each([
  { kind: 'windows', distro: 'drive-windows', refused: false },
  { kind: 'wsl', distro: 'drive-mapped', refused: true }
])(
  'lets an agent clone to D: only when Windows says it is its own drive ($kind)',
  async ({ kind, distro, refused }) => {
    const { runtime } = await chatIn(distro)
    placeIn(distro, runtime, {
      getSettings: () => ({
        workspaceDir: 'C:\\work',
        localWindowsRuntimeDefault: { kind: 'wsl', distro }
      })
    })
    drive.hostsOn.mockReturnValue(true)
    drive.lookUp.mockResolvedValue(kind)
    const clone = vi.spyOn(runtime, 'setupProjectClone').mockRejectedValue(new Error('reached'))

    await new RpcDispatcher({ runtime, methods: REPO_METHODS }).dispatch({
      id: 'rpc',
      authToken: 'test-token',
      method: 'projectHostSetup.clone',
      params: {
        projectId: 'p',
        hostId: 'local',
        url: 'https://example.com/a/app.git',
        destination: 'D:\\code'
      },
      orchestrationCompatibilityEvidence: { agentSessionId: CHAT }
    })

    expect(drive.lookUp).toHaveBeenCalledWith('D')
    expect(clone.mock.calls.length > 0).toBe(!refused)
  }
)

it('refuses an agent’s chat launch in a stopped distro without checking the agent’s program there', async () => {
  const distro = 'shell-chat'
  const { runtime } = await chatIn(distro)
  const { worktree } = placeIn(distro, runtime)
  vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields.
    {
      getSettings: () => ({
        terminalWindowsShell: 'wsl.exe',
        terminalWindowsWslDistro: distro
      }),
      getProjects: () => [],
      getRepos: () => []
    } as never
  )
  // Runs `opencode --version` in the workspace folder.
  const checkProgram = vi
    .spyOn(runtime.parts.chatHost, 'getStructuredAgentSessionCreateSupport')
    .mockRejectedValue(new Error('checked'))
  const record = vi
    .spyOn(runtime.parts.host, 'openAgentSessionRecordStore')
    .mockRejectedValue(new Error('reached'))

  expect(
    await new RpcDispatcher({ runtime, methods: AGENT_LAUNCH_METHODS }).dispatch({
      id: 'rpc',
      authToken: 'test-token',
      method: 'agent.launchReplay',
      params: {
        agent: 'opencode',
        surface: 'chat',
        target: { kind: 'existing', worktree },
        operationId: mintAgentSessionOperationId(HOST_TEST_NOW)
      },
      orchestrationCompatibilityEvidence: { agentSessionId: CHAT }
    })
  ).toMatchObject({ ok: false, error: { code: 'wsl_distro_stopped' } })
  expect(checkProgram).not.toHaveBeenCalled()
  expect(record).not.toHaveBeenCalled()
})

it('skips a scheduled run whose new workspace goes into a stopped distro', async () => {
  const distro = 'scheduled-workspace'
  await chatIn(distro)
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-stopped-distro-test-'))
  const store = createStore()
  store.addRepo({
    id: 'repo',
    path: 'C:\\code\\proj',
    displayName: 'repo',
    badgeColor: '#fff',
    addedAt: 1
  })
  store.updateSettings({ workspaceDir: `\\\\wsl.localhost\\${distro}\\home\\dev\\work` })
  const automation = store.createAutomation({
    name: 'Check',
    prompt: 'Check',
    agentId: 'claude',
    projectId: 'repo',
    workspaceMode: 'new_per_run',
    timezone: 'UTC',
    rrule: 'FREQ=DAILY',
    dtstart: HOST_TEST_NOW
  })
  const launch = vi.fn().mockRejectedValue(new Error('reached'))
  const service = new AutomationService(store, {
    terminalLauncher: { available: () => true, launch }
  })
  const spread = store.parts.automations.getAutomationScheduleSpreadMs(
    automation,
    automation.nextRunAt
  )
  vi.spyOn(Date, 'now').mockReturnValue(automation.nextRunAt + spread + 1)
  service.start()
  await vi.waitFor(() =>
    expect(store.listAutomationRuns(automation.id)[0]).toMatchObject({
      status: 'skipped_unavailable',
      error: `The WSL distro ${distro} is stopped, so this scheduled run did not start it. Start the distro or use Run now; later runs go ahead while it runs.`
    })
  )
  service.stop()
  expect(launch).not.toHaveBeenCalled()
})

it('asks the start gate before a bot’s event run in a stopped distro', async () => {
  const distro = 'event-bot'
  await chatIn(distro)
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-stopped-distro-test-'))
  const { store, automation } = await storeWith({
    bot: { botId: bot.id, runsIn: 'chat', chat: { sessionId: 'home-chat' }, resultsTo: 'chat' },
    on: [{ id: 'rule', source: 'telegram', event: 'message' }]
  })
  vi.spyOn(store, 'getFolderWorkspaces').mockReturnValue([
    { ...AGENT_HOME, folderPath: `\\\\wsl.localhost\\${distro}\\home\\dev\\bot` }
  ])
  const launch = vi.fn().mockRejectedValue(new Error('reached'))
  const service = new AutomationService(store, { botDispatcher: launch })
  const event: AutomationRunEvent = {
    triggerId: 'rule',
    source: 'telegram',
    event: 'message',
    key: 'message-1',
    occurredAt: Date.now()
  }
  const reserve = vi.fn<EventStartGate['reserve']>()
  const gate = { reserve, created: vi.fn() }

  reserve.mockResolvedValueOnce({ retryAt: Date.now() + 60_000 })
  expect(await service.runForEvent(automation.id, event, gate)).toBeNull()
  expect(reserve).toHaveBeenCalledTimes(1)
  expect(store.listAutomationRuns(automation.id)).toEqual([])

  // An event is not repeated, so once let through it may start the distro.
  reserve.mockResolvedValueOnce({ event, runId: 'run-1' })
  await service.runForEvent(automation.id, event, gate)
  expect(launch).toHaveBeenCalledTimes(1)
})
