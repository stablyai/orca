import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as WorktreeListingModule from '../../../git/worktrees/catalog/worktree-listing'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { Repo } from '../../../../shared/repository/repo-types'
import { WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE } from '../../../../shared/worktree/catalog/worktree-scan-failure'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { withTeammateLists } from '../../../bots/team-share/teammate-workspace-lists'
import { scopeMissingGitSelectorErrorForCaller } from '../../../bots/team-share/teammate-workspace-view'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { failedWorktreeRemovals } from '../../../workspaces/removal/worktree-removal-table'
import { resolveAgentSessionLaunchDirectory } from '../../agent-session/launch/agent-session-launch-directory'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import { WorkspaceSelectorGitNotFoundError } from './missing-git-selector-error'
import { resolveRuntimeAgentDetectionHost } from './runtime-agent-detection-host'
import { workspaceRecordGone } from './workspace-record-gone'

const { readTranslatedWorktreeGraph, createLocalAdminFingerprintVerifier } = vi.hoisted(() => ({
  readTranslatedWorktreeGraph: vi.fn(),
  createLocalAdminFingerprintVerifier: vi.fn(() => undefined)
}))

vi.mock('../../../git/worktrees/catalog/worktree-list-reader', () => ({
  readTranslatedWorktreeGraph
}))
vi.mock('../../../git/worktrees/catalog/worktree-listing', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeListingModule>()),
  annotateSparseCheckoutStatus: async (_repoPath: string, worktrees: GitWorktreeInfo[]) => worktrees
}))
vi.mock('./repo-worktree-admin-fingerprint', () => ({
  createLocalAdminFingerprintVerifier
}))

import { _resetWorktreeScanCacheForTests } from '../../../git/worktrees/catalog/worktree-scan-cache'
import { forgetWorktreeCatalogForRepo } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcCallerScope } from '../../rpc/callers/rpc-caller-scope'
import type { RpcContext, RpcMethod, RpcRequest } from '../../rpc/core'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { BROWSER_CORE_METHODS } from '../../rpc/methods/browser/browser-core'
import { TERMINAL_METHODS } from '../../rpc/methods/terminal/terminal'
import { WORKTREE_CATALOG_METHODS } from '../../rpc/methods/workspaces/worktree-catalog-methods'
import { WORKTREE_SHOW_METHOD } from '../../rpc/methods/workspaces/worktree-show-method'
import { resolveQualifiedAgentDetectionHost } from '../../rpc/methods/preflight/preflight-workspace-target'

let nextRepoId = 0
const createdRepoIds: string[] = []

function makeGitRepo(overrides: Partial<Repo> = {}): Repo {
  nextRepoId += 1
  const id = overrides.id ?? `missing-git-repo-${nextRepoId}`
  createdRepoIds.push(id)
  return {
    id,
    path: overrides.path ?? `/repos/missing-git-${nextRepoId}`,
    displayName: overrides.displayName ?? `missing-git-${nextRepoId}`,
    badgeColor: 'blue',
    addedAt: 0,
    kind: 'git',
    ...overrides
  }
}

function spawnGitEnoent(binary = 'git'): NodeJS.ErrnoException {
  const syscall = `spawn ${binary}`
  return Object.assign(new Error(`${syscall} ENOENT`), {
    code: 'ENOENT',
    syscall,
    path: binary,
    stdout: '',
    stderr: ''
  })
}

function missingRepoFolderError(cwd: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`Repository folder not found: ${cwd}`), {
    code: 'ENOENT',
    syscall: 'spawn git',
    path: 'git',
    stdout: '',
    stderr: ''
  })
}

function createHarness(repos: Repo[], worktreeMetaById: Record<string, WorktreeMeta> = {}) {
  const store = partialRuntimeStore({
    getRepos: () => repos,
    getRepo: (id) => repos.find((repo) => repo.id === id),
    getProjects: () => [],
    getProjectGroups: () => [],
    getWorktreeMeta: (id) => worktreeMetaById[id],
    peekWorktreeMetaForHost: (id, hostId) => {
      const meta = worktreeMetaById[id]
      return meta && meta.hostId === hostId ? meta : undefined
    },
    setWorktreeMeta: () => ({
      displayName: '',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0
    })
  })
  const runtime = new OrcaRuntimeService(store)
  runtime.setPtyController({
    spawn: async () => ({ id: 'stub-pty' }),
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null
  })
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [
      ...TERMINAL_METHODS,
      ...BROWSER_CORE_METHODS,
      ...WORKTREE_CATALOG_METHODS,
      WORKTREE_SHOW_METHOD
    ]
  })
  const call = (method: string, params: RpcRequest['params'], callerScope?: RpcCallerScope) =>
    dispatcher.dispatch(
      { id: 'req-1', authToken: 'test', method, params },
      callerScope ? { callerScope, pairedDeviceId: 'share-device', clientKind: 'runtime' } : {}
    )
  return { runtime, call }
}

describe('missing-Git worktree selector diagnostics', () => {
  beforeEach(() => {
    _resetWorktreeScanCacheForTests()
    readTranslatedWorktreeGraph.mockReset()
  })

  afterEach(() => {
    for (const id of createdRepoIds.splice(0)) {
      forgetWorktreeCatalogForRepo(id)
    }
    _resetWorktreeScanCacheForTests()
    vi.restoreAllMocks()
  })

  it.each([
    ['git', (repo: Repo) => `path:${repo.path}`],
    ['git.exe', (repo: Repo) => `id:${repo.id}::${repo.path}`],
    ['git', (repo: Repo) => `id:${repo.id}::/worktrees/linked`],
    ['git', (repo: Repo) => `name:${repo.displayName}`],
    ['git', (repo: Repo) => repo.id],
    ['git', (repo: Repo) => repo.path]
  ])(
    'explains missing Git on PATH (%s) for matching selector across terminal and worktree RPCs',
    async (binary, buildSelector) => {
      const repo = makeGitRepo({ displayName: 'DemoApp', path: '/repos/demo-app' })
      readTranslatedWorktreeGraph.mockRejectedValue(spawnGitEnoent(binary))
      const { call } = createHarness([repo])
      const selector = buildSelector(repo)

      const rpcCalls: readonly (readonly [string, RpcRequest['params']])[] = [
        ['worktree.show', { worktree: selector, matchFolderWorkspaces: true }],
        ['terminal.create', { worktree: selector }],
        ...(selector.startsWith('id:')
          ? []
          : ([['terminal.list', { worktree: selector }]] as const))
      ]
      for (const [method, params] of rpcCalls) {
        const response = await call(method, params)
        expect(response).toMatchObject({
          ok: false,
          error: {
            code: 'selector_not_found',
            data: {
              cause: WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE,
              repoId: repo.id,
              repoPath: repo.path
            }
          }
        })
        if (!response.ok) {
          expect(response.error.message).toMatch(/cannot find Git on PATH/i)
          expect(response.error.message).toMatch(/install Git|existing Git executable/i)
          expect(response.error.message).toMatch(/restart Orca/i)
        }
      }
    }
  )

  it('does not trigger missing-Git advice for a missing repository folder', async () => {
    const repo = makeGitRepo({ path: '/repos/deleted-folder' })
    readTranslatedWorktreeGraph.mockRejectedValue(missingRepoFolderError(repo.path))
    const { call } = createHarness([repo])

    const response = await call('terminal.list', { worktree: `path:${repo.path}` })
    expect(response).toMatchObject({
      ok: false,
      error: {
        code: 'selector_not_found',
        message: 'selector_not_found'
      }
    })
    if (!response.ok) {
      expect(response.error.data).toBeUndefined()
    }
  })

  it('does not trigger missing-Git advice for unrelated selector typos', async () => {
    const repo = makeGitRepo({ displayName: 'RealRepo', path: '/repos/real-repo' })
    readTranslatedWorktreeGraph.mockRejectedValue(spawnGitEnoent('git'))
    const { call } = createHarness([repo])

    for (const typo of [
      'path:/repos/other-typo',
      'id:other-repo::/repos/real-repo',
      'name:WrongRepo',
      'branch:main',
      'unrelated-typo'
    ]) {
      const response = await call('worktree.show', { worktree: typo, matchFolderWorkspaces: true })
      expect(response).toMatchObject({
        ok: false,
        error: {
          code: 'selector_not_found',
          message: 'selector_not_found'
        }
      })
      if (!response.ok) {
        expect(response.error.data).toBeUndefined()
      }
    }
  })

  it('does not trigger missing-Git advice for non-Git spawn errors or normal git failures', async () => {
    const wslRepo = makeGitRepo({ path: '/repos/wsl-err' })
    const badRepo = makeGitRepo({ path: '/repos/not-a-repo' })
    readTranslatedWorktreeGraph.mockImplementation(async (repoPath: string) => {
      if (repoPath === wslRepo.path) {
        throw spawnGitEnoent('wsl.exe')
      }
      throw Object.assign(new Error('fatal: not a git repository'), {
        code: 128,
        stderr: 'fatal: not a git repository'
      })
    })
    const { call } = createHarness([wslRepo, badRepo])

    for (const repo of [wslRepo, badRepo]) {
      const response = await call('terminal.list', { worktree: `path:${repo.path}` })
      expect(response).toMatchObject({
        ok: false,
        error: {
          code: 'selector_not_found',
          message: 'selector_not_found'
        }
      })
    }
  })

  it('clears the missing-Git diagnostic once a later scan succeeds', async () => {
    const repo = makeGitRepo({ path: '/repos/recovered-repo' })
    readTranslatedWorktreeGraph.mockRejectedValueOnce(spawnGitEnoent('git'))
    const { runtime, call } = createHarness([repo])

    const failed = await call('terminal.list', { worktree: `path:${repo.path}` })
    expect(failed).toMatchObject({
      ok: false,
      error: {
        code: 'selector_not_found',
        data: { cause: WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE }
      }
    })

    readTranslatedWorktreeGraph.mockResolvedValue([
      {
        path: repo.path,
        head: 'abc123',
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: true
      }
    ])
    runtime.invalidateWorktreeCatalog(repo.id)

    const missingLinked = await call('worktree.show', {
      worktree: `id:${repo.id}::/repos/recovered-repo-gone`,
      matchFolderWorkspaces: true
    })
    expect(missingLinked).toMatchObject({
      ok: false,
      error: {
        code: 'selector_not_found',
        message: 'selector_not_found'
      }
    })
  })

  it('keeps exact-id removal metadata fallback and trash-only retry bypass under missing-Git scans', async () => {
    const repo = makeGitRepo({ displayName: 'DemoApp', path: '/repos/demo-app' })
    const worktreePath = '/repos/demo-app-wt'
    const worktreeId = `${repo.id}::${worktreePath}`
    const unrecordedId = `${repo.id}::/repos/demo-app-missing`
    readTranslatedWorktreeGraph.mockRejectedValue(spawnGitEnoent('git'))
    const { runtime } = createHarness([repo], {
      [worktreeId]: {
        displayName: 'wt',
        comment: '',
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0,
        hostId: LOCAL_EXECUTION_HOST_ID,
        instanceId: 'inst-1'
      }
    })
    failedWorktreeRemovals.set(worktreeId, {
      worktreeId,
      repoId: repo.id,
      repoPath: repo.path,
      worktreePath,
      trashPath: '/repos/.orca-trash-1',
      branch: 'feat',
      head: 'abc123',
      deleteBranch: false,
      force: true,
      requestedAt: 1
    })
    try {
      const target = await runtime.resolveWorktreeRemovalTarget(
        `id:${worktreeId}`,
        LOCAL_EXECUTION_HOST_ID
      )
      expect(target).toMatchObject({
        id: worktreeId,
        repoId: repo.id,
        path: worktreePath,
        instanceId: 'inst-1'
      })
      expect(target.registered).toBeUndefined()
      expect(target.checkoutGuard).toBeUndefined()

      await expect(
        runtime.resolveWorktreeRemovalTarget(`id:${unrecordedId}`, LOCAL_EXECUTION_HOST_ID)
      ).rejects.toBeInstanceOf(WorkspaceSelectorGitNotFoundError)
    } finally {
      failedWorktreeRemovals.delete(worktreeId)
    }
  })

  it('keeps default-host agent detection fallback for unqualified worktree IDs under missing-Git scans', async () => {
    const repo = makeGitRepo({ displayName: 'DemoApp', path: '/repos/demo-app' })
    const worktreeId = `${repo.id}::${repo.path}`
    readTranslatedWorktreeGraph.mockRejectedValue(spawnGitEnoent('git'))
    const { runtime } = createHarness([repo])

    await expect(runtime.resolveAgentDetectionHost(worktreeId)).resolves.toEqual({ kind: 'local' })
    await expect(resolveQualifiedAgentDetectionHost(runtime, { worktreeId })).resolves.toEqual({
      kind: 'local'
    })

    await expect(
      resolveRuntimeAgentDetectionHost(
        {
          store: runtime.requireStore(),
          resolveRepo: async () => repo,
          resolveWorktree: async () => {
            throw new Error('selector_ambiguous')
          }
        },
        worktreeId
      )
    ).rejects.toThrow('selector_ambiguous')
  })

  it('keeps saved-catalog launchFolderMissing detection for unpinned chats under missing-Git scans without flagging live checkouts', async () => {
    const repo = makeGitRepo({ displayName: 'DemoApp', path: '/repos/demo-app' })
    const liveWorktreeId = `${repo.id}::/repos/demo-app-live`
    const removedWorktreeId = `${repo.id}::/repos/demo-app-removed`
    readTranslatedWorktreeGraph.mockRejectedValue(spawnGitEnoent('git'))
    const { runtime } = createHarness([repo], {
      [liveWorktreeId]: {
        displayName: 'live',
        comment: '',
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0,
        hostId: LOCAL_EXECUTION_HOST_ID
      }
    })
    const store = runtime.requireStore()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch directory resolution reads only isWorkspaceGone.
    setStructuredAgentSessionHost({
      deps: {
        isWorkspaceGone: (workspaceId: string, hostId: typeof LOCAL_EXECUTION_HOST_ID) =>
          workspaceRecordGone(store, workspaceId, hostId)
      }
    } as never)
    const makeRecord = (workspaceId: string) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch directory resolution reads only sessionId, location, and launchDirectory.
      ({
        sessionId: testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a21'),
        location: {
          workspaceId,
          workspaceKind: 'git-worktree',
          executionHostId: LOCAL_EXECUTION_HOST_ID
        }
      }) as unknown as AgentSessionRecord
    try {
      await expect(
        resolveAgentSessionLaunchDirectory(
          {
            store: { pinLaunchDirectory: async () => makeRecord(removedWorktreeId) },
            resolveWorkspacePath: async (workspaceId) =>
              (await runtime.resolveRuntimeFileTarget(`id:${workspaceId}`)).worktree.path
          },
          makeRecord(removedWorktreeId)
        )
      ).rejects.toMatchObject({ reason: 'launchFolderMissing' })

      await expect(
        resolveAgentSessionLaunchDirectory(
          {
            store: { pinLaunchDirectory: async () => makeRecord(liveWorktreeId) },
            resolveWorkspacePath: async (workspaceId) =>
              (await runtime.resolveRuntimeFileTarget(`id:${workspaceId}`)).worktree.path
          },
          makeRecord(liveWorktreeId)
        )
      ).rejects.toBeInstanceOf(WorkspaceSelectorGitNotFoundError)

      // A failed scan can miss a live twin-host checkout; keep the missing-Git error instead of launchFolderMissing.
      const twinStore = partialRuntimeStore({
        getRepos: () => [repo, { ...repo, path: '/remote/demo-app' }]
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch directory resolution reads only isWorkspaceGone.
      setStructuredAgentSessionHost({
        deps: {
          isWorkspaceGone: (workspaceId: string, hostId: typeof LOCAL_EXECUTION_HOST_ID) =>
            workspaceRecordGone(twinStore, workspaceId, hostId)
        }
      } as never)
      await expect(
        resolveAgentSessionLaunchDirectory(
          {
            store: { pinLaunchDirectory: async () => makeRecord(removedWorktreeId) },
            resolveWorkspacePath: async (workspaceId) =>
              (await runtime.resolveRuntimeFileTarget(`id:${workspaceId}`)).worktree.path
          },
          makeRecord(removedWorktreeId)
        )
      ).rejects.toBeInstanceOf(WorkspaceSelectorGitNotFoundError)
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  it('redacts missing-Git repo details outside a workspace teammate’s shared repo set while preserving in-scope diagnostics', async () => {
    const ownerRepo = makeGitRepo({
      id: 'repo-owner-secret',
      displayName: 'OwnerPrivateApp',
      path: '/repos/owner-private-app'
    })
    const sharedRepo = makeGitRepo({
      id: 'repo-shared-agent',
      displayName: 'SharedAgentApp',
      path: '/repos/shared-agent-app'
    })
    readTranslatedWorktreeGraph.mockRejectedValue(spawnGitEnoent('git'))
    const { runtime, call } = createHarness([ownerRepo, sharedRepo])
    vi.spyOn(runtime, 'browserTabList').mockImplementation(async (params) => {
      if (params.worktree) {
        await runtime.resolveRuntimeFileTarget(params.worktree)
      }
      return { tabs: [] }
    })

    const teammateScope: RpcCallerScope = {
      kind: 'bot-share',
      botId: 'bot-shared',
      accountId: 'acct-alice',
      workspaceTier: true
    }
    vi.spyOn(runtime, 'readAgentWorkspaceSet').mockResolvedValue({
      homeKey: folderWorkspaceKey('home-shared'),
      keys: new Set<WorkspaceKey>([
        folderWorkspaceKey('home-shared'),
        worktreeWorkspaceKey(`${sharedRepo.id}::${sharedRepo.path}`)
      ]),
      repoIds: new Set([sharedRepo.id]),
      groupIds: new Set()
    })

    // Unshared owner repo: teammate gets bare selector_not_found with no repo name, ID, or path.
    const unsharedCalls: readonly (readonly [string, RpcRequest['params']])[] = [
      ['terminal.list', { worktree: `path:${ownerRepo.path}` }],
      ['terminal.list', { worktree: `name:${ownerRepo.displayName}` }],
      ['terminal.list', { worktree: ownerRepo.id }],
      ['browser.tabList', { worktree: `path:${ownerRepo.path}` }],
      ['browser.tabList', { worktree: `name:${ownerRepo.displayName}` }],
      ['browser.tabList', { worktree: `id:${ownerRepo.id}::${ownerRepo.path}` }],
      ['worktree.show', { worktree: `name:${ownerRepo.displayName}`, matchFolderWorkspaces: true }],
      ['terminal.create', { worktree: `path:${ownerRepo.path}` }]
    ]
    for (const [method, params] of unsharedCalls) {
      const response = await call(method, params, teammateScope)
      expect(response, `${method} ${JSON.stringify(params)}`).toMatchObject({
        ok: false,
        error: {
          code: 'selector_not_found',
          message: 'selector_not_found'
        }
      })
      if (!response.ok) {
        expect(response.error.data).toBeUndefined()
        expect(response.error.message).not.toContain(ownerRepo.displayName)
        expect(response.error.message).not.toContain(ownerRepo.path)
        expect(response.error.message).not.toContain(ownerRepo.id)
      }
    }

    // Owner still receives full actionable diagnostics for the same repo.
    const ownerResponse = await call('terminal.list', { worktree: `path:${ownerRepo.path}` })
    expect(ownerResponse).toMatchObject({
      ok: false,
      error: {
        code: 'selector_not_found',
        data: {
          cause: WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE,
          repoId: ownerRepo.id,
          repoPath: ownerRepo.path
        }
      }
    })

    // Shared in-scope repo: teammate still receives actionable missing-Git diagnostics.
    for (const [method, params] of [
      ['terminal.list', { worktree: `path:${sharedRepo.path}` }],
      ['worktree.show', { worktree: `name:${sharedRepo.displayName}`, matchFolderWorkspaces: true }]
    ] as const) {
      const response = await call(method, params, teammateScope)
      expect(response, `${method} ${JSON.stringify(params)}`).toMatchObject({
        ok: false,
        error: {
          code: 'selector_not_found',
          data: {
            cause: WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE,
            repoId: sharedRepo.id,
            repoPath: sharedRepo.path
          }
        }
      })
      if (!response.ok) {
        expect(response.error.message).toContain(sharedRepo.displayName)
        expect(response.error.message).toContain(sharedRepo.path)
      }
    }

    // Browser listing on an in-scope repo preserves the actionable missing-Git message too.
    const sharedBrowser = await call(
      'browser.tabList',
      { worktree: `id:${sharedRepo.id}::${sharedRepo.path}` },
      teammateScope
    )
    expect(sharedBrowser).toMatchObject({
      ok: false,
      error: {
        code: 'selector_not_found'
      }
    })
    if (!sharedBrowser.ok) {
      expect(sharedBrowser.error.message).toContain(sharedRepo.displayName)
      expect(sharedBrowser.error.message).toContain(sharedRepo.path)
    }
  })

  it('selects an in-scope repo diagnostic when a duplicate displayName also matches an unshared repo', async () => {
    const ownerRepo = makeGitRepo({
      id: 'repo-owner-dup',
      displayName: 'SharedName',
      path: '/repos/owner/shared-name'
    })
    const sharedRepo = makeGitRepo({
      id: 'repo-shared-dup',
      displayName: 'SharedName',
      path: '/repos/agent/shared-name'
    })
    readTranslatedWorktreeGraph.mockRejectedValue(spawnGitEnoent('git'))
    const { runtime, call } = createHarness([ownerRepo, sharedRepo])

    const teammateScope: RpcCallerScope = {
      kind: 'bot-share',
      botId: 'bot-shared',
      accountId: 'acct-alice',
      workspaceTier: true
    }
    vi.spyOn(runtime, 'readAgentWorkspaceSet').mockResolvedValue({
      homeKey: 'folder:home-shared',
      keys: new Set(['folder:home-shared']),
      repoIds: new Set([sharedRepo.id]),
      groupIds: new Set()
    })

    const response = await call(
      'terminal.list',
      { worktree: `name:${sharedRepo.displayName}` },
      teammateScope
    )
    expect(response).toMatchObject({
      ok: false,
      error: {
        code: 'selector_not_found',
        data: {
          cause: WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE,
          repoId: sharedRepo.id,
          repoPath: sharedRepo.path
        }
      }
    })
    if (!response.ok) {
      expect(response.error.message).toContain(sharedRepo.path)
      expect(response.error.message).not.toContain(ownerRepo.path)
      expect(response.error.message).not.toContain(ownerRepo.id)
    }
  })

  it('enforces teammate repo scope in withTeammateLists, worker-start OrchestrationError, chats-only scope, and fail-closed lookups', async () => {
    const ownerRepo = makeGitRepo({
      id: 'repo-owner-direct',
      displayName: 'OwnerDirectRepo',
      path: '/repos/owner-direct'
    })
    const sharedRepo = makeGitRepo({
      id: 'repo-shared-direct',
      displayName: 'SharedDirectRepo',
      path: '/repos/shared-direct'
    })
    const { runtime } = createHarness([ownerRepo, sharedRepo])
    const teammateScope: RpcCallerScope = {
      kind: 'bot-share',
      botId: 'bot-shared',
      accountId: 'acct-alice',
      workspaceTier: true
    }
    const chatsOnlyScope: RpcCallerScope = {
      kind: 'bot-share',
      botId: 'bot-shared',
      accountId: 'acct-alice'
    }
    const readSet = vi.spyOn(runtime, 'readAgentWorkspaceSet').mockResolvedValue({
      homeKey: 'folder:home-shared',
      keys: new Set(['folder:home-shared']),
      repoIds: new Set([sharedRepo.id]),
      groupIds: new Set()
    })

    // Direct withTeammateLists wrapper enforces scope without RpcDispatcher.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: withTeammateLists reads name and handler only.
    const wrappedOutOfScope = withTeammateLists({
      name: 'terminal.list',
      handler: async () => {
        throw new WorkspaceSelectorGitNotFoundError(ownerRepo)
      }
    } as unknown as RpcMethod)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: withTeammateLists reads runtime and callerScope only.
    const ctx = { runtime, callerScope: teammateScope } as unknown as RpcContext
    await expect(wrappedOutOfScope.handler({}, ctx)).rejects.toThrow(/^selector_not_found$/)

    // OrchestrationError wrapping missing-Git data for an out-of-scope repo strips repo details.
    const orchestrationMissingGit = new OrchestrationError(
      'selector_not_found',
      `Orca cannot find Git on PATH to scan "${ownerRepo.displayName}" (${ownerRepo.path}). Nothing was started; no effects were applied.`,
      {
        cause: WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE,
        repoId: ownerRepo.id,
        repoPath: ownerRepo.path,
        effectsApplied: false,
        flag: '--worktree',
        value: `name:${ownerRepo.displayName}`
      }
    )
    const scopedOrch = await scopeMissingGitSelectorErrorForCaller(
      runtime,
      teammateScope,
      orchestrationMissingGit
    )
    expect(scopedOrch).toBeInstanceOf(OrchestrationError)
    const orchErr = scopedOrch as OrchestrationError
    expect(orchErr.code).toBe('selector_not_found')
    expect(orchErr.message).not.toContain(ownerRepo.path)
    expect(orchErr.message).not.toContain(ownerRepo.id)
    expect(orchErr.data).toEqual({
      effectsApplied: false,
      flag: '--worktree',
      value: `name:${ownerRepo.displayName}`
    })

    // Chats-only teammate gets no repo details even for the shared agent's repo.
    const chatsOnlyScoped = await scopeMissingGitSelectorErrorForCaller(
      runtime,
      chatsOnlyScope,
      new WorkspaceSelectorGitNotFoundError(sharedRepo)
    )
    expect(chatsOnlyScoped).toBeInstanceOf(Error)
    expect((chatsOnlyScoped as Error).message).toBe('selector_not_found')
    expect(chatsOnlyScoped).not.toBeInstanceOf(WorkspaceSelectorGitNotFoundError)

    // Fail-closed when readAgentWorkspaceSet throws.
    readSet.mockRejectedValueOnce(new Error('store_unavailable'))
    const failClosed = await scopeMissingGitSelectorErrorForCaller(
      runtime,
      teammateScope,
      new WorkspaceSelectorGitNotFoundError(sharedRepo)
    )
    expect(failClosed).toBeInstanceOf(Error)
    expect((failClosed as Error).message).toBe('selector_not_found')
    expect(failClosed).not.toBeInstanceOf(WorkspaceSelectorGitNotFoundError)
  })
})
