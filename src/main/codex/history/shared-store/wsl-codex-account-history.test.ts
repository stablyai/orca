import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import type * as UncPathAccess from '../../../wsl/filesystem/unc-path-access'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import { toWindowsWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { getWslSelectionKey } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { makeRuntimePtySpawnTestDeps } from '../../../ipc/pty/runtime/spawn-preflight-test-deps-fixture'
import { createRuntimePtySpawnState } from '../../../ipc/pty/runtime/spawn-state'
import { prepareRuntimePtySpawn } from '../../../ipc/pty/runtime/spawn-preflight'
import {
  assertPrivateWslCodexHistoryForRestore,
  createWslPrivateHistoryEvidence
} from './wsl-private-codex-history'
import { healWslCodexHistory } from './wsl-codex-history-heal'
import { WslCodexAccountHistoryLaunches } from './wsl-codex-account-history'
import type { WslHistoryGuestSession } from './wsl-codex-history-guest'
import type { WslHistoryRequest, WslHistoryResult } from './wsl-codex-history-protocol'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import * as FolderPathStatus from '../../../project-groups/folder-workspace-path-status'
import { OrcaRuntimeRpcServer } from '../../../runtime/rpc/server/runtime-rpc'
import { STATUS_METHODS } from '../../../runtime/rpc/methods/host-management/status'
import { TERMINAL_QUERY_METHODS } from '../../../runtime/rpc/methods/terminal/terminal-query-methods'
import {
  createEnvironmentFromPairingOffer,
  getPreferredPairedRuntimeConnection
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import {
  closeRemoteRuntimeRequestConnection,
  sendRemoteRuntimeSharedControlRequest
} from '../../../ipc/runtime-environments/connections/runtime-environment-request-connections'
import { resolvePairedCodexRestore } from '../../../ipc/runtime-environments/connectivity/wsl-paired-codex-restore'
import {
  readRegistryDefault,
  WSL_DEFAULT_DISTRO_TTL_MS
} from '../../../wsl/discovery/wsl-default-distro'

const { runProcess, spawnProcess, uncProbe, openWslHistorySession } = vi.hoisted(() => ({
  runProcess: vi.fn(),
  spawnProcess: vi.fn(),
  uncProbe: vi.fn(),
  openWslHistorySession: vi.fn()
}))

vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess,
  spawnProcess
}))
vi.mock('../../../wsl/filesystem/unc-path-access', async (importOriginal) => ({
  ...(await importOriginal<typeof UncPathAccess>()),
  wslUncDirectoryExistsAsync: uncProbe
}))
vi.mock('./wsl-codex-history-guest', () => ({ openWslHistorySession }))

const launch = {
  distro: 'Ubuntu',
  storeHome: '/home/orca/.codex',
  sourceHome: '/mnt/history/.codex',
  launchedHome: '/home/orca/account',
  accountHomes: ['/home/orca/account'],
  shared: true
}

function privateWslSettings() {
  const home = toWindowsWslUncPath(launch.launchedHome, launch.distro)
  return {
    ...getDefaultSettings(getAppEnvironment().getPath('userData')),
    codexShareHistoryAcrossAccounts: false,
    codexManagedAccounts: [
      {
        id: 'managed',
        email: 'fixture@example.invalid',
        managedHomePath: home,
        managedHomeRuntime: 'wsl' as const,
        wslDistro: launch.distro,
        wslLinuxHomePath: launch.launchedHome,
        createdAt: 0,
        updatedAt: 0,
        lastAuthenticatedAt: 0
      }
    ],
    activeCodexManagedAccountIdsByRuntime: {
      host: null,
      wsl: { [getWslSelectionKey(launch.distro)]: 'managed' }
    }
  }
}

function guest(
  handle: (
    request: WslHistoryRequest,
    signal: AbortSignal
  ) => WslHistoryResult | Promise<WslHistoryResult>
) {
  const closed = Promise.withResolvers<void>()
  const session: WslHistoryGuestSession = {
    closed: closed.promise,
    retired: closed.promise,
    close: closed.resolve,
    request: (request, { signal }) => ({
      id: 1,
      ready: Promise.resolve(false),
      result: Promise.resolve(handle(request, signal))
    })
  }
  return session
}

it('defers recovery after a guest disconnect until the next explicit launch', async () => {
  const operations: string[] = []
  const importing = Promise.withResolvers<WslHistoryResult>()
  let cancelled: AbortSignal | undefined
  const first = guest((request, signal) => {
    operations.push(request.op)
    if (request.op === 'import') {
      cancelled = signal
      return importing.promise
    }
    return { result: 'shared' }
  })
  const second = guest((request) => {
    operations.push(request.op)
    return { result: 'imported' }
  })
  const open = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  const history = new WslCodexAccountHistoryLaunches(open)

  await history.prepareLaunch(launch, null)
  expect(open).not.toHaveBeenCalled()
  const foreground = Promise.withResolvers<void>()
  await history.prepareLaunch(launch, foreground.promise)
  expect(operations).toEqual(['pass'])
  foreground.resolve()
  await vi.waitFor(() => expect(operations).toEqual(['pass', 'import']))
  first.close()
  await first.closed
  expect(cancelled?.aborted).toBe(true)
  importing.resolve({ result: 'stopped' })
  await history.prepareLaunch(launch, null)
  expect(open).toHaveBeenCalledTimes(1)
  expect(operations).toEqual(['pass', 'import'])

  await history.prepareLaunch(launch, Promise.resolve())
  await second.closed
  expect(open).toHaveBeenCalledTimes(2)
  expect(operations).toEqual(['pass', 'import', 'import'])
})

it('cancels an import when its source becomes ineligible and retires the drained guest', async () => {
  const importing = Promise.withResolvers<AbortSignal>()
  const session = guest((request, signal) => {
    if (request.op !== 'import') {
      return { result: 'pending' }
    }
    importing.resolve(signal)
    return new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve({ result: 'stopped' }), { once: true })
    })
  })
  const open = vi.fn().mockResolvedValue(session)
  const history = new WslCodexAccountHistoryLaunches(open)
  await history.prepareLaunch({ ...launch, accountHomes: [] }, Promise.resolve())
  const signal = await importing.promise
  history.cancelImports(() => false)
  expect(signal.aborted).toBe(true)
  await session.closed
  expect(open).toHaveBeenCalledTimes(1)
})

it('holds the passive restore before workspace, WSL and guest access until explicit unshare succeeds', async () => {
  const platform = process.platform
  const settings = privateWslSettings()
  const workspaceAdmission = new Error('workspace admission')
  const restore = () =>
    prepareRuntimePtySpawn(
      createRuntimePtySpawnState(
        {
          ...makeRuntimePtySpawnTestDeps(),
          getSettings: () => settings,
          assertWorkspaceAcceptsNewPty: () => {
            throw workspaceAdmission
          }
        },
        {
          rows: 24,
          cols: 80,
          cwd: toWindowsWslUncPath('/home/orca/project', launch.distro),
          shellOverride: 'wsl.exe',
          resumeOrigin: 'saved',
          launchAgent: 'codex'
        }
      )
    )
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    await expect(restore()).rejects.toThrow('terminal_spawn_deferred:user_resume_required')
    expect(runProcess).not.toHaveBeenCalled()
    expect(spawnProcess).not.toHaveBeenCalled()
    expect(uncProbe).not.toHaveBeenCalled()
    expect(openWslHistorySession).not.toHaveBeenCalled()

    const privateLaunch = { ...launch, shared: false }
    const incomplete = guest(() => ({ result: 'incomplete' }))
    const complete = guest((request) => {
      if (request.op === 'pass' && request.mode === 'unshare') {
        return { result: 'unshared' }
      }
      return { result: 'pending' }
    })
    const history = new WslCodexAccountHistoryLaunches(async () => incomplete)
    await expect(history.prepareLaunch(privateLaunch, Promise.resolve())).rejects.toThrow(
      'terminal_spawn_deferred:user_resume_required'
    )
    await incomplete.closed
    await expect(restore()).rejects.toThrow('terminal_spawn_deferred:user_resume_required')

    await new WslCodexAccountHistoryLaunches(async () => complete).prepareLaunch(
      privateLaunch,
      Promise.resolve()
    )
    await complete.closed
    await expect(restore()).rejects.toBe(workspaceAdmission)

    settings.codexShareHistoryAcrossAccounts = true
    const share = guest(() => ({ result: 'incomplete' }))
    await new WslCodexAccountHistoryLaunches(async () => share).prepareLaunch(
      launch,
      Promise.resolve()
    )
    await share.closed
    await expect(restore()).rejects.toBe(workspaceAdmission)
    settings.codexShareHistoryAcrossAccounts = false
    await expect(restore()).rejects.toThrow('terminal_spawn_deferred:user_resume_required')
  } finally {
    Object.defineProperty(process, 'platform', { value: platform })
  }
})

it('leaves a sharing-on restored account eligible before it has any private proof', () => {
  const settings = { ...privateWslSettings(), codexShareHistoryAcrossAccounts: true }
  expect(
    assertPrivateWslCodexHistoryForRestore(settings, {
      runtime: 'wsl',
      wslDistro: launch.distro
    })
  ).toBeUndefined()
})

it('does not reopen the guest for a settled private home', async () => {
  const home = '/home/orca/settled-account'
  const privateLaunch = { ...launch, launchedHome: home, accountHomes: [home], shared: false }
  const session = guest((request) => ({
    result: request.op === 'pass' ? (request.mode === 'unshare' ? 'unshared' : 'shared') : 'pending'
  }))
  const opens = vi.fn()
  const history = new WslCodexAccountHistoryLaunches(async () => {
    opens()
    return session
  })
  await history.prepareLaunch(privateLaunch, Promise.resolve())
  await session.closed
  for (let count = 0; count < 10; count += 1) {
    await history.prepareLaunch(privateLaunch, Promise.resolve())
  }
  expect(opens).toHaveBeenCalledTimes(1)
})

it('keeps a newer shared launch in force when an older private proof read finishes late', async () => {
  const delayedProof = Promise.withResolvers<boolean>()
  let verified = true
  let lastMode: string | undefined
  const evidence = {
    has: vi.fn(async () => verified).mockImplementationOnce(() => delayedProof.promise),
    invalidate: async () => {
      verified = false
    },
    record: async () => {
      verified = true
    }
  }
  const history = new WslCodexAccountHistoryLaunches(
    async () =>
      guest((request) => {
        if (request.op === 'pass') {
          lastMode = request.mode
          return { result: request.mode === 'share' ? 'shared' : 'unshared' }
        }
        return { result: 'pending', pending: [] }
      }),
    evidence
  )
  const older = history.prepareLaunch(
    { ...launch, sourceHome: null, shared: false },
    Promise.resolve()
  )
  const deferred = expect(older).rejects.toThrow('terminal_spawn_deferred:user_resume_required')
  await history.prepareLaunch({ ...launch, sourceHome: null }, Promise.resolve())
  delayedProof.resolve(true)
  await deferred
  expect(lastMode).toBe('share')
  expect(verified).toBe(false)
})

it('shares registry-only default discovery across a restore burst and expires the result', async () => {
  const startedAt = performance.now()
  const clock = vi.spyOn(performance, 'now').mockReturnValue(startedAt)
  runProcess.mockResolvedValue({ code: 1 })
  try {
    await expect(Promise.all([readRegistryDefault(), readRegistryDefault()])).resolves.toEqual([
      'unreadable',
      'unreadable'
    ])
    await expect(readRegistryDefault()).resolves.toBe('unreadable')
    expect(runProcess).toHaveBeenCalledTimes(1)
    expect(runProcess.mock.calls[0][0]).toMatchObject({
      program: expect.stringMatching(/reg\.exe$/i)
    })
    clock.mockReturnValue(startedAt + WSL_DEFAULT_DISTRO_TTL_MS + 1)
    await expect(readRegistryDefault()).resolves.toBe('unreadable')
    expect(runProcess).toHaveBeenCalledTimes(2)
  } finally {
    runProcess.mockReset()
    clock.mockRestore()
  }
})

const pane = {
  worktreeId: 'folder:wsl-restore',
  tabId: '11111111-1111-4111-8111-111111111111',
  leafId: '22222222-2222-4222-8222-222222222222'
}

it.each(['folder', 'git', 'ambiguous Git'] as const)(
  'holds a saved %s workspace pane before Git, the running list, or UNC',
  async (kind) => {
    const settings = privateWslSettings()
    const { tabId, leafId } = pane
    const paneKey = `${tabId}:${leafId}`
    const workspace = storeFolderWorkspace({
      id: 'wsl-restore',
      projectGroupId: 'group',
      folderPath: toWindowsWslUncPath('/home/orca/project', launch.distro)
    })
    const repo = {
      id: 'wsl-restore-git',
      path: workspace.folderPath,
      displayName: 'Git fixture',
      badgeColor: 'blue',
      addedAt: 1,
      kind: 'git' as const
    }
    const worktreeId = kind !== 'folder' ? `${repo.id}::${repo.path}` : pane.worktreeId
    const session = getDefaultWorkspaceSession()
    session.tabsByWorktree[worktreeId] = [
      {
        id: tabId,
        worktreeId,
        ptyId: 'stale-pty',
        title: 'Codex',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.terminalLayoutsByTabId[tabId] = {
      root: { type: 'leaf', leafId },
      activeLeafId: leafId,
      expandedLeafId: null,
      ptyIdsByLeafId: { [leafId]: 'stale-pty' }
    }
    session.sleepingAgentSessionsByPaneKey = {
      [paneKey]: {
        paneKey,
        tabId,
        worktreeId,
        agent: 'codex',
        origin: 'quit',
        providerSession: { key: 'session_id', id: 'saved-codex-session' },
        prompt: '',
        state: 'working',
        capturedAt: 1,
        updatedAt: 1
      }
    }
    const runtime = new OrcaRuntimeService(
      partialRuntimeStore({
        getFolderWorkspaces: () => [workspace],
        getFolderWorkspace: () => workspace,
        getRepos: () =>
          kind === 'ambiguous Git'
            ? [repo, { ...repo, path: '/srv/project', connectionId: 'remote' }]
            : kind === 'git'
              ? [repo]
              : [],
        getRepo: (id) => (kind === 'git' && id === repo.id ? repo : undefined),
        getSettings: () => settings,
        getWorkspaceSession: () => session
      })
    )
    runProcess.mockClear()
    const pathProbe = vi.spyOn(FolderPathStatus, 'getResolvedFolderWorkspacePathStatus')
    const platform = process.platform
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      await expect(
        runtime.ensureRestoredPaneStarted({ ...pane, worktreeId }, { automatic: true })
      ).rejects.toThrow('terminal_spawn_deferred:user_resume_required')
      expect(runProcess.mock.calls.length).toBe(0)
      expect(spawnProcess.mock.calls.length).toBe(0)
      expect(pathProbe).not.toHaveBeenCalled()
      expect(uncProbe).not.toHaveBeenCalled()
      expect(openWslHistorySession).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(process, 'platform', { value: platform })
      pathProbe.mockRestore()
    }
  }
)

it('holds a paired pane without a ready socket and only adopts a live match proved on that socket', async () => {
  const settings = privateWslSettings()
  const runtime = new OrcaRuntimeService()
  runProcess.mockClear()
  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath: getAppEnvironment().getPath('userData'),
    enableWebSocket: true,
    wsPort: 0,
    methods: [...STATUS_METHODS, ...TERMINAL_QUERY_METHODS]
  })
  await server.start()
  const platform = process.platform
  const environmentId = 'paired-wsl-restore'
  try {
    const offer = server.createPairingOffer({ address: '127.0.0.1', scope: 'runtime', name: 'QA' })
    if (!offer.available) {
      throw new Error('WebSocket pairing unavailable')
    }
    const environment = createEnvironmentFromPairingOffer({
      id: environmentId,
      name: 'QA',
      now: 1,
      offer: parsePairingCode(offer.pairingUrl)!,
      runtimeId: runtime.getRuntimeId()
    })
    environment.orcadDeployment = {
      kind: 'wsl',
      distro: launch.distro,
      localPort: 1,
      remotePort: 1
    }
    runtime.registerPty('paired-pty', pane.worktreeId, null, {
      tabId: pane.tabId,
      leafId: pane.leafId,
      terminalHandle: 'term_paired_restore'
    })
    const connection = getPreferredPairedRuntimeConnection(environment)
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const restore = () => resolvePairedCodexRestore(environment, settings, pane)
    await expect(restore()).rejects.toThrow('terminal_spawn_deferred:user_resume_required')
    const nestedSshPane = { ...pane, nestedSshTargetId: 'nested-ssh' }
    await expect(
      resolvePairedCodexRestore(environment, settings, nestedSshPane)
    ).resolves.toBeNull()
    expect(server.readClientActivity().openConnections).toBe(0)
    expect(runProcess.mock.calls.length).toBe(0)
    expect(spawnProcess.mock.calls.length).toBe(0)
    expect(uncProbe).not.toHaveBeenCalled()
    expect(openWslHistorySession).not.toHaveBeenCalled()

    await sendRemoteRuntimeSharedControlRequest(environment.id, connection, 'status.get', {}, 5_000)
    await expect(restore()).resolves.toMatchObject({
      handle: 'term_paired_restore',
      ptyId: 'paired-pty',
      connected: true
    })
    expect(server.readClientActivity().openConnections).toBe(1)
    await expect(
      resolvePairedCodexRestore(environment, settings, { ...pane, worktreeId: 'folder:other' })
    ).rejects.toThrow('terminal_spawn_deferred:user_resume_required')
  } finally {
    Object.defineProperty(process, 'platform', { value: platform })
    closeRemoteRuntimeRequestConnection(environmentId)
    await server.stop()
  }
})

it('does not trust stale on-disk private-history markers across restarts or downgrades', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'orca-wsl-private-downgrade-'))
  try {
    const markerDir = join(userData, 'wsl-private-codex-history')
    const key = createHash('sha256')
      .update(launch.distro.trim().toLowerCase())
      .update('\0')
      .update(launch.launchedHome)
      .digest('hex')
    await mkdir(markerDir, { recursive: true })
    await writeFile(join(markerDir, key), '')
    const evidence = createWslPrivateHistoryEvidence(() => userData)
    await expect(
      assertPrivateWslCodexHistoryForRestore(
        privateWslSettings(),
        { runtime: 'wsl', wslDistro: launch.distro },
        evidence
      )
    ).rejects.toThrow('terminal_spawn_deferred:user_resume_required')
  } finally {
    await rm(userData, { recursive: true, force: true })
  }
})

it('scopes failed heal-thread caching per WSL distro', async () => {
  const rollout = 'rollout-2026-12-04T10-00-00-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a59.jsonl'
  const storeHome = '/home/alice/.codex'
  const ubuntuReads: string[] = []
  const debianReads: string[] = []
  const debianCleared: string[] = []
  const healGuest = (
    handle: (request: WslHistoryRequest) => WslHistoryResult | Promise<WslHistoryResult>
  ): WslHistoryGuestSession => {
    const closed = Promise.withResolvers<void>()
    return {
      closed: closed.promise,
      retired: closed.promise,
      close: closed.resolve,
      request: (request) => ({
        id: 1,
        ready: Promise.resolve(request.op === 'heal-open'),
        result: Promise.resolve().then(() => handle(request))
      })
    }
  }
  const ubuntuSession = healGuest((request) => {
    if (request.op === 'heal-open') {
      return { result: 'healed' }
    }
    if (request.op === 'heal-read') {
      ubuntuReads.push(request.threadId)
      throw new Error('codex app-server thread/read failed: no rollout found')
    }
    if (request.op === 'heal-clear') {
      return { result: 'cleared' }
    }
    return { result: 'pending' }
  })
  const debianSession = healGuest((request) => {
    if (request.op === 'heal-open') {
      return { result: 'healed' }
    }
    if (request.op === 'heal-read') {
      debianReads.push(request.threadId)
      return { result: 'read' }
    }
    if (request.op === 'heal-clear') {
      debianCleared.push(...request.names)
      return { result: 'cleared' }
    }
    return { result: 'pending' }
  })
  const controller = new AbortController()
  await healWslCodexHistory('Ubuntu', storeHome, [rollout], ubuntuSession, controller.signal)
  await healWslCodexHistory('Debian', storeHome, [rollout], debianSession, controller.signal)
  expect(ubuntuReads).toEqual(['0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a59'])
  expect(debianReads).toEqual(['0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a59'])
  expect(debianCleared).toEqual([rollout])
})

it('runs retried import before recovery heal and keeps cached failures across unchanged imports', async () => {
  const retried = 'rollout-2026-12-04T11-00-00-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a60.jsonl'
  const failed = 'rollout-2026-12-04T11-00-01-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a61.jsonl'
  const retriedId = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a60'
  const failedId = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a61'
  const events: string[] = []
  const makeSession = (
    handle: (request: WslHistoryRequest) => WslHistoryResult | Promise<WslHistoryResult>
  ): WslHistoryGuestSession => {
    const closed = Promise.withResolvers<void>()
    return {
      closed: closed.promise,
      retired: closed.promise,
      close: closed.resolve,
      request: (request) => ({
        id: 1,
        ready: Promise.resolve(request.op === 'heal-open'),
        result: Promise.resolve().then(() => handle(request))
      })
    }
  }
  const failOnce = makeSession((request) => {
    if (request.op === 'heal-open') {
      return { result: 'healed' }
    }
    if (request.op === 'heal-read') {
      throw new Error('codex app-server thread/read failed: invalid rollout')
    }
    return { result: 'cleared' }
  })
  await healWslCodexHistory(
    launch.distro,
    launch.storeHome,
    [failed],
    failOnce,
    new AbortController().signal
  )

  const importing = Promise.withResolvers<WslHistoryResult>()
  const first = makeSession((request) => {
    if (request.op === 'import') {
      return importing.promise
    }
    return { result: 'shared' }
  })
  const second = makeSession((request) => {
    events.push(request.op)
    if (request.op === 'import') {
      return { result: 'imported', pending: [retried, failed] }
    }
    if (request.op === 'heal-open') {
      return { result: 'healed' }
    }
    if (request.op === 'heal-read') {
      expect(request.threadId).toBe(retriedId)
      expect(request.threadId).not.toBe(failedId)
      return { result: 'read' }
    }
    if (request.op === 'heal-clear') {
      return { result: 'cleared' }
    }
    return { result: 'pending' }
  })
  const open = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  const history = new WslCodexAccountHistoryLaunches(open)
  await history.prepareLaunch(launch, Promise.resolve())
  first.close()
  await first.closed
  importing.resolve({ result: 'stopped' })

  await history.prepareLaunch(launch, Promise.resolve())
  await second.closed
  expect(events).toEqual(['import', 'heal-open', 'heal-read', 'heal-clear'])
})
