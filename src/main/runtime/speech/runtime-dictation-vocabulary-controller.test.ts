import '../rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getDefaultVoiceSettings,
  getDefaultWorkspaceSession
} from '#shared/orca-profiles/constants'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { Repo } from '#shared/repository/repo-types'
import { composeWorktreeId } from '#shared/worktree/id'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { RemoteWorkspaceVocabularyDeps } from '../../speech/remote-workspace-dictation-vocabulary'
import {
  clearWorkspaceDictationVocabularyCache,
  resolveBuiltInDictationTerms
} from '../../speech/workspace-dictation-vocabulary-service'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../orca-runtime'
import { RpcDispatcher } from '../rpc/dispatcher'
import { SPEECH_METHODS } from '../rpc/methods/speech/speech'
import { RuntimeDictationVocabularyController } from './runtime-dictation-vocabulary-controller'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const tempDirs: string[] = []

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeWorktreeMeta(displayName: string, instanceId: string): WorktreeMeta {
  return {
    displayName,
    instanceId,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1
  }
}

function makeFolderRepo(overrides: Partial<Repo> & Pick<Repo, 'id' | 'path'>): Repo {
  return {
    displayName: overrides.id,
    badgeColor: '#000000',
    addedAt: 1,
    kind: 'folder',
    ...overrides
  }
}

function bridgeToOwnerDispatcher(
  ownerDispatcher: RpcDispatcher,
  expectedEnvironmentId: string,
  dispatched: {
    environmentId: string
    method: string
    params: Record<string, unknown>
    ok: boolean
    errorCode?: string
    errorMessage?: string
  }[]
): RemoteWorkspaceVocabularyDeps {
  let reqSeq = 0
  return {
    resolveEnvironmentIdForHost: async (hostId) => {
      if (hostId === `runtime:${expectedEnvironmentId}` || hostId === 'ssh:prod-box') {
        return expectedEnvironmentId
      }
      return null
    },
    callRemoteRuntime: async ({
      environmentId,
      method,
      params,
      signal
    }): Promise<RuntimeRpcResponse<unknown>> => {
      if (environmentId !== expectedEnvironmentId) {
        dispatched.push({ environmentId, method, params, ok: false, errorCode: 'not_found' })
        return {
          id: 'wrong-env',
          ok: false,
          error: { code: 'not_found', message: 'unknown environment' }
        }
      }
      reqSeq += 1
      const response = await ownerDispatcher.dispatch(
        { id: `rpc-${reqSeq}`, authToken: 'paired-token', method, params },
        {
          clientKind: 'runtime',
          pairedDeviceId: 'desktop-peer-1',
          callerScope: { kind: 'runtime-paired', grants: [] },
          signal
        }
      )
      dispatched.push({
        environmentId,
        method,
        params,
        ok: response.ok,
        ...(response.ok
          ? {}
          : { errorCode: response.error.code, errorMessage: response.error.message })
      })
      return response.ok
        ? {
            id: response.id,
            ok: true,
            result: response.result,
            _meta: { runtimeId: 'owner-runtime-1' }
          }
        : { id: response.id, ok: false, error: response.error }
    }
  }
}

afterEach(async () => {
  clearWorkspaceDictationVocabularyCache()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('RuntimeDictationVocabularyController', () => {
  it('resolves the active worktree when worktree selector is omitted and works with speech disabled', async () => {
    const wtPath = await createTempDir('orca-rpc-vocab-')
    await writeFile(join(wtPath, 'audio.ts'), 'export const PitchLimit = 5\n')
    const repo: Repo = {
      id: 'repo-opt-in',
      path: wtPath,
      displayName: 'Opt-In Repo',
      badgeColor: '#000000',
      addedAt: 1,
      dictationVocabularySharing: true
    }
    const worktreeId = composeWorktreeId(repo.id, wtPath)
    const store = partialRuntimeStore({
      getSettings: () => ({ voice: { ...getDefaultVoiceSettings(), enabled: false } }),
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getWorkspaceSession: () => ({ ...getDefaultWorkspaceSession(), activeWorktreeId: worktreeId })
    })
    const controller = new RuntimeDictationVocabularyController({
      getStore: () => store,
      resolveWorkspaceSelector: vi.fn(),
      resolveWorkspacePath: async () => wtPath,
      getWorkspaceSessionForWorktree: () => ({
        ...getDefaultWorkspaceSession(),
        activeWorktreeId: worktreeId
      }),
      readConversationTexts: () => []
    })

    const result = await controller.getVocabulary({ limit: 25 })
    expect(result.shared).toBe(true)
    expect(result.worktreeId).toBe(worktreeId)
    expect(result.repoId).toBe(repo.id)
    expect(result.entries).toEqual([
      { term: 'PitchLimit', aliases: ['pitch limit'], source: 'workspace' }
    ])
  })

  it('fails closed when an explicit worktree belongs to a repository without opt-in sharing', async () => {
    const wtPath = await createTempDir('orca-rpc-vocab-off-')
    await writeFile(join(wtPath, 'audio.ts'), 'export const SecretPitchLimit = 5\n')
    const repo: Repo = {
      id: 'repo-off',
      path: wtPath,
      displayName: 'Private Repo',
      badgeColor: '#000000',
      addedAt: 1
    }
    const worktreeId = composeWorktreeId(repo.id, wtPath)
    const store = partialRuntimeStore({
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getWorkspaceSession: () => ({ ...getDefaultWorkspaceSession(), activeWorktreeId: null })
    })
    const resolveWorkspaceSelector = vi.fn().mockResolvedValue({
      id: worktreeId,
      path: wtPath
    })
    const controller = new RuntimeDictationVocabularyController({
      getStore: () => store,
      resolveWorkspaceSelector,
      resolveWorkspacePath: async () => wtPath,
      getWorkspaceSessionForWorktree: () => null,
      readConversationTexts: () => []
    })

    const result = await controller.getVocabulary({ worktree: 'branch:main' })
    expect(resolveWorkspaceSelector).toHaveBeenCalledWith('branch:main', { matchFolders: true })
    expect(result.shared).toBe(false)
    expect(result.entries).toEqual([])
  })

  it('honors resolved.hostId before store.getRepo when one repoId has mixed local and remote registrations', async () => {
    const localWtPath = await createTempDir('orca-mixed-host-local-')
    await writeFile(join(localWtPath, 'audio.ts'), 'export const MixedHostLocalSymbol = 7\n')
    const remoteFirstRepo = makeFolderRepo({
      id: 'repo-shared-id',
      path: '/srv/remote-copy',
      executionHostId: 'runtime:env-prod'
    })
    const localSecondRepo = makeFolderRepo({
      id: 'repo-shared-id',
      path: localWtPath,
      executionHostId: 'local'
    })
    const localWorktreeId = composeWorktreeId(localSecondRepo.id, localWtPath)

    const remoteFirstStore = partialRuntimeStore({
      getRepos: () => [remoteFirstRepo, localSecondRepo],
      // Simulates store.getRepo(id) returning the first (remote) registration.
      getRepo: (id) => (id === 'repo-shared-id' ? remoteFirstRepo : undefined)
    })
    const localController = new RuntimeDictationVocabularyController({
      getStore: () => remoteFirstStore,
      resolveWorkspaceSelector: vi.fn().mockResolvedValue({
        id: localWorktreeId,
        repoId: 'repo-shared-id',
        path: localWtPath,
        hostId: 'local'
      }),
      resolveWorkspacePath: async () => localWtPath,
      getWorkspaceSessionForWorktree: () => null,
      readConversationTexts: () => []
    })

    const localScan = await localController.scanWorkspaceSymbols({
      worktree: `id:${localWorktreeId}`
    })
    expect(localScan.completed).toBe(true)
    expect(localScan.candidates.map((candidate) => candidate.term)).toContain(
      'MixedHostLocalSymbol'
    )

    // Conversely, when the first registration is local but resolved.hostId is remote, never scan local disk.
    const localFirstStore = partialRuntimeStore({
      getRepos: () => [localSecondRepo, remoteFirstRepo],
      getRepo: (id) => (id === 'repo-shared-id' ? localSecondRepo : undefined)
    })
    const remoteController = new RuntimeDictationVocabularyController({
      getStore: () => localFirstStore,
      resolveWorkspaceSelector: vi.fn().mockResolvedValue({
        id: localWorktreeId,
        repoId: 'repo-shared-id',
        path: localWtPath,
        hostId: 'runtime:env-prod'
      }),
      resolveWorkspacePath: async () => localWtPath,
      getWorkspaceSessionForWorktree: () => null,
      readConversationTexts: () => []
    })
    const remoteScan = await remoteController.scanWorkspaceSymbols({
      worktree: `id:${localWorktreeId}`
    })
    expect(remoteScan).toEqual({ candidates: [], completed: false })
  })

  it('routes two-host built-in and external vocabulary over real RpcDispatcher and enforces owner sharing gate', async () => {
    const localDir = await createTempDir('orca-two-host-local-')
    const remoteDir = await createTempDir('orca-two-host-remote-')
    await mkdir(join(localDir, 'src'), { recursive: true })
    await mkdir(join(remoteDir, 'src'), { recursive: true })
    await writeFile(join(localDir, 'src', 'local.ts'), 'export const LocalDesktopOnlySymbol = 1\n')
    await writeFile(
      join(remoteDir, 'src', 'service.ts'),
      'export const RemoteRuntimeOnlySymbol = 1\n'
    )
    await writeFile(
      join(remoteDir, 'src', 'active_tab.ts'),
      'export const RemoteActiveOpenSymbol = 2\n'
    )
    await writeFile(join(remoteDir, '.env'), 'HIDDEN_ENV_TOKEN=HiddenEnvSecretSymbol\n')

    let ownerSharingEnabled = false
    const remoteWorktreeId = composeWorktreeId('repo-remote', remoteDir)
    const ownerRepo = (): Repo =>
      makeFolderRepo({
        id: 'repo-remote',
        path: remoteDir,
        dictationVocabularySharing: ownerSharingEnabled
      })
    const ownerStore = partialRuntimeStore({
      getSettings: () => ({ voice: { ...getDefaultVoiceSettings(), enabled: false } }),
      getRepos: () => [ownerRepo()],
      getRepo: (id) => (id === 'repo-remote' ? ownerRepo() : undefined),
      getProjects: () => [],
      getProjectGroups: () => [],
      getProjectHostSetups: () => [],
      getAllWorktreeMeta: () => ({
        [remoteWorktreeId]: makeWorktreeMeta('Remote Repo', 'owner-inst-1')
      }),
      getWorkspaceSession: () => ({
        ...getDefaultWorkspaceSession(),
        activeWorktreeId: remoteWorktreeId
      })
    })
    const ownerRuntime = new OrcaRuntimeService(ownerStore)
    const ownerDispatcher = new RpcDispatcher({ runtime: ownerRuntime, methods: SPEECH_METHODS })

    // Non-paired local CLI, mobile, and bot-share callers must not invoke internal symbol scans.
    const cliRejected = await ownerDispatcher.dispatch({
      id: 'cli-1',
      authToken: 'local-token',
      method: 'speech.dictation.workspaceSymbols',
      params: { worktree: `id:${remoteWorktreeId}` }
    })
    expect(cliRejected).toMatchObject({ ok: false, error: { code: 'forbidden' } })

    const mobileRejected = await ownerDispatcher.dispatch(
      {
        id: 'mobile-1',
        authToken: 'mobile-token',
        method: 'speech.dictation.workspaceSymbols',
        params: { worktree: `id:${remoteWorktreeId}` }
      },
      { clientKind: 'mobile', pairedDeviceId: 'phone-1', callerScope: { kind: 'mobile' } }
    )
    expect(mobileRejected).toMatchObject({ ok: false, error: { code: 'forbidden' } })

    const teammateRejected = await ownerDispatcher.dispatch(
      {
        id: 'teammate-1',
        authToken: 'share-token',
        method: 'speech.dictation.workspaceSymbols',
        params: { worktree: `id:${remoteWorktreeId}` }
      },
      {
        clientKind: 'runtime',
        pairedDeviceId: 'teammate-1',
        callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-1' }
      }
    )
    expect(teammateRejected).toMatchObject({ ok: false, error: { code: 'forbidden' } })

    const desktopRepo = makeFolderRepo({
      id: 'repo-remote',
      path: remoteDir,
      executionHostId: 'runtime:env-prod',
      // Stale true on requesting desktop while owning host has sharing disabled (CWE-863).
      dictationVocabularySharing: true
    })
    const desktopStore = partialRuntimeStore({
      getSettings: () => ({
        voice: { ...getDefaultVoiceSettings(), enabled: true, dictationWorkspaceVocabulary: true }
      }),
      getRepos: () => [desktopRepo],
      getRepo: (id) => (id === desktopRepo.id ? desktopRepo : undefined),
      getWorkspaceSession: () => ({
        ...getDefaultWorkspaceSession(),
        activeWorktreeId: remoteWorktreeId
      })
    })

    // Without remote routing, desktop must NOT scan local disk for a remote-owned worktree.
    const noBridgeTerms = await resolveBuiltInDictationTerms(desktopStore, {
      worktreeId: remoteWorktreeId,
      worktreePath: localDir,
      executionHostId: 'runtime:env-prod',
      openFilePaths: [join(localDir, 'src', 'local.ts')]
    })
    expect(noBridgeTerms.map((entry) => entry.term)).not.toContain('LocalDesktopOnlySymbol')
    expect(noBridgeTerms.map((entry) => entry.term)).not.toContain('RemoteRuntimeOnlySymbol')

    const dispatched: {
      environmentId: string
      method: string
      params: Record<string, unknown>
      ok: boolean
      errorCode?: string
      errorMessage?: string
    }[] = []
    const remoteDeps = bridgeToOwnerDispatcher(ownerDispatcher, 'env-prod', dispatched)

    // 1. Built-in dictation for runtime:env-prod scans remoteDir via real owner RpcDispatcher.
    const builtInRuntimeTerms = await resolveBuiltInDictationTerms(
      desktopStore,
      {
        worktreeId: remoteWorktreeId,
        worktreePath: localDir,
        executionHostId: 'runtime:env-prod',
        openFilePaths: [join(localDir, 'src', 'local.ts')],
        openFileRelativePaths: ['src/active_tab.ts', '.env']
      },
      { remoteDeps }
    )
    expect(dispatched).toEqual([
      expect.objectContaining({
        environmentId: 'env-prod',
        method: 'speech.dictation.workspaceSymbols',
        ok: true
      })
    ])
    const runtimeTermNames = builtInRuntimeTerms.map((entry) => entry.term)
    expect(dispatched.map((call) => call.method)).toContain('speech.dictation.workspaceSymbols')
    expect(runtimeTermNames).toContain('RemoteRuntimeOnlySymbol')
    expect(runtimeTermNames).toContain('RemoteActiveOpenSymbol')
    expect(runtimeTermNames).not.toContain('LocalDesktopOnlySymbol')
    expect(runtimeTermNames).not.toContain('HiddenEnvSecretSymbol')

    // 2. Managed SSH workspace resolves through the owning host dispatcher without local reads.
    const sshRepo = makeFolderRepo({
      id: 'repo-remote',
      path: remoteDir,
      executionHostId: 'ssh:prod-box'
    })
    const sshStore = partialRuntimeStore({
      getSettings: () => ({
        voice: { ...getDefaultVoiceSettings(), enabled: true, dictationWorkspaceVocabulary: true }
      }),
      getRepos: () => [sshRepo],
      getRepo: (id) => (id === sshRepo.id ? sshRepo : undefined)
    })
    const builtInSshTerms = await resolveBuiltInDictationTerms(
      sshStore,
      {
        worktreeId: remoteWorktreeId,
        worktreePath: localDir,
        executionHostId: 'ssh:prod-box',
        openFileRelativePaths: ['src/active_tab.ts']
      },
      { remoteDeps }
    )
    expect(builtInSshTerms.map((entry) => entry.term)).toContain('RemoteRuntimeOnlySymbol')
    expect(builtInSshTerms.map((entry) => entry.term)).not.toContain('LocalDesktopOnlySymbol')

    // 3. External sharing: desktop holds stale dictationVocabularySharing: true, owner holds false.
    const desktopController = new RuntimeDictationVocabularyController({
      getStore: () => desktopStore,
      resolveWorkspaceSelector: vi.fn(),
      resolveWorkspacePath: async () => remoteDir,
      getWorkspaceSessionForWorktree: () => desktopStore.getWorkspaceSession(),
      readConversationTexts: () => [],
      remoteDeps
    })
    const blockedSnapshot = await desktopController.getVocabulary({ limit: 50 })
    expect(dispatched.map((call) => call.method)).toContain('speech.dictation.vocabulary')
    expect(blockedSnapshot.shared).toBe(false)
    expect(blockedSnapshot.entries).toEqual([])

    // 4. Once owner enables dictationVocabularySharing, external snapshot serves real remote symbols.
    ownerSharingEnabled = true
    clearWorkspaceDictationVocabularyCache()
    const allowedSnapshot = await desktopController.getVocabulary({ limit: 50 })
    expect(allowedSnapshot.shared).toBe(true)
    const allowedTerms = allowedSnapshot.entries.map((entry) => entry.term)
    expect(allowedTerms).toContain('RemoteRuntimeOnlySymbol')
    expect(allowedTerms).toContain('RemoteActiveOpenSymbol')
    expect(allowedTerms).not.toContain('LocalDesktopOnlySymbol')
    expect(allowedTerms).not.toContain('HiddenEnvSecretSymbol')
  })

  it.skipIf(process.platform === 'win32')(
    'rejects symlinks escaping the remote worktree or targeting sensitive files on the owning host (CWE-22)',
    async () => {
      const remoteDir = await createTempDir('orca-remote-symlink-wt-')
      const outsideDir = await createTempDir('orca-remote-symlink-outside-')
      await mkdir(join(remoteDir, 'src'), { recursive: true })
      await writeFile(join(remoteDir, 'src', 'safe.ts'), 'export const SafeRemoteSymbol = 1\n')
      await writeFile(join(remoteDir, '.env'), 'API_SECRET=SensitiveEnvLinkSymbol\n')
      await writeFile(join(outsideDir, 'secret.ts'), 'export const EscapedHostSecretSymbol = 9\n')
      await symlink(join(outsideDir, 'secret.ts'), join(remoteDir, 'src', 'escape_link.ts'))
      await symlink(join(remoteDir, '.env'), join(remoteDir, 'src', 'env_link.ts'))

      const remoteWorktreeId = composeWorktreeId('repo-symlink', remoteDir)
      const ownerRepo = makeFolderRepo({
        id: 'repo-symlink',
        path: remoteDir,
        dictationVocabularySharing: true
      })
      const ownerStore = partialRuntimeStore({
        getSettings: () => ({ voice: { ...getDefaultVoiceSettings(), enabled: false } }),
        getRepos: () => [ownerRepo],
        getRepo: (id) => (id === ownerRepo.id ? ownerRepo : undefined),
        getProjects: () => [],
        getProjectGroups: () => [],
        getProjectHostSetups: () => [],
        getAllWorktreeMeta: () => ({
          [remoteWorktreeId]: makeWorktreeMeta('Symlink Repo', 'owner-symlink-1')
        }),
        getWorkspaceSession: () => ({
          ...getDefaultWorkspaceSession(),
          activeWorktreeId: remoteWorktreeId
        })
      })
      const ownerRuntime = new OrcaRuntimeService(ownerStore)
      const ownerDispatcher = new RpcDispatcher({ runtime: ownerRuntime, methods: SPEECH_METHODS })
      const dispatched: {
        environmentId: string
        method: string
        params: Record<string, unknown>
        ok: boolean
        errorCode?: string
        errorMessage?: string
      }[] = []
      const remoteDeps = bridgeToOwnerDispatcher(ownerDispatcher, 'env-symlink', dispatched)

      const desktopRepo = makeFolderRepo({
        id: 'repo-symlink',
        path: remoteDir,
        executionHostId: 'runtime:env-symlink',
        dictationVocabularySharing: true
      })
      const desktopStore = partialRuntimeStore({
        getSettings: () => ({
          voice: { ...getDefaultVoiceSettings(), enabled: true, dictationWorkspaceVocabulary: true }
        }),
        getRepos: () => [desktopRepo],
        getRepo: (id) => (id === desktopRepo.id ? desktopRepo : undefined),
        getWorkspaceSession: () => ({
          ...getDefaultWorkspaceSession(),
          activeWorktreeId: remoteWorktreeId
        })
      })

      const builtInTerms = await resolveBuiltInDictationTerms(
        desktopStore,
        {
          worktreeId: remoteWorktreeId,
          executionHostId: 'runtime:env-symlink',
          openFileRelativePaths: ['src/escape_link.ts', 'src/env_link.ts', 'src/safe.ts']
        },
        { remoteDeps }
      )
      const builtInNames = builtInTerms.map((entry) => entry.term)
      expect(builtInNames).toContain('SafeRemoteSymbol')
      expect(builtInNames).not.toContain('EscapedHostSecretSymbol')
      expect(builtInNames).not.toContain('SensitiveEnvLinkSymbol')

      const desktopController = new RuntimeDictationVocabularyController({
        getStore: () => desktopStore,
        resolveWorkspaceSelector: vi.fn(),
        resolveWorkspacePath: async () => remoteDir,
        getWorkspaceSessionForWorktree: () => desktopStore.getWorkspaceSession(),
        readConversationTexts: () => [],
        remoteDeps
      })
      const snapshot = await desktopController.getVocabulary({ limit: 50 })
      const snapshotTerms = snapshot.entries.map((entry) => entry.term)
      expect(snapshot.shared).toBe(true)
      expect(snapshotTerms).toContain('SafeRemoteSymbol')
      expect(snapshotTerms).not.toContain('EscapedHostSecretSymbol')
      expect(snapshotTerms).not.toContain('SensitiveEnvLinkSymbol')
    }
  )
})
