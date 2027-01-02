import { mkdir, mkdtemp, realpath, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, toNamespacedPath } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { deriveAiVaultScopeSessionPaths } from '#shared/ai-vault/scanning/ai-vault-scope-paths'
import { aiVaultChatFolderRequest } from '#shared/ai-vault/resume/ai-vault-resume-preparation'
import { buildAiVaultLocalResumeStartup } from '#shared/ai-vault/resume/ai-vault-resume-startup'
import { chatFolderNow, withMovedChatFolders } from '../../../ai-vault/scope/moved-chat-folders'
import { installSessionSearchScopeCatalogSource } from '../../../ai-vault-search/scope/session-search-scope-catalog'
import { aiVaultSessionAt } from '#shared/ai-vault/session-display/ai-vault-session-test-fixture'
import { resolveAiVaultSessionWorktreeInfo } from '#shared/ai-vault/session-display/ai-vault-session-worktree'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import { resolveSessionSearchScope } from '../../../ai-vault-search/scope/session-search-scope-resolution'
import { sessionSearchScopeCatalogFromStore } from '../../../ai-vault-search/scope/session-search-store-scope-catalog'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import { linkManagedWorktreeHistory } from './worktree-history-path'
import { OrcaRuntimeService } from '../../orca-runtime'

it('recovers sessions after a checkout is moved and re-imported, including after reopening the profile', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-link-history-')))
  testState.dir = root
  onTestFinished(async () => {
    await closeTestStores()
    await removeTempDirs([root])
  })
  const former = join(root, 'old-app')
  const session = {
    ...aiVaultSessionAt(join(former, 'src')),
    agent: 'codex' as const,
    sessionId: 'chat',
    resumeCommand: 'stale'
  }
  await gitExecFileAsync(['init', '--quiet', former], { cwd: root })
  const repo = makeRepo({ id: 'repo', path: join(root, 'new-app'), kind: 'git' })
  await mkdir(join(former, 'src'))
  await rename(former, repo.path)
  const store = createStore()
  store.addRepo(repo)
  const runtime = new OrcaRuntimeService(store)
  const selector = `path:${repo.path}`
  const before = await runtime.parts.catalog.showManagedWorktree(selector)
  const owner = (row: typeof before) =>
    resolveAiVaultSessionWorktreeInfo({
      session,
      worktrees: [row],
      activeWorktreeId: row.id
    })
  expect(owner(before)?.status).toBe('unavailable')
  const live = join(root, 'existing')
  await mkdir(live)
  await expect(linkManagedWorktreeHistory(runtime.parts, selector, live)).rejects.toThrow(
    'still exists'
  )
  const claimed = join(root, 'claimed')
  const group = store.createProjectGroup({
    name: 'Folders',
    parentPath: root,
    connectionId: null,
    parentGroupId: null,
    createdFrom: 'manual'
  })
  const folder = store.createFolderWorkspace({ projectGroupId: group.id, folderPath: claimed })
  await expect(
    linkManagedWorktreeHistory(runtime.parts, selector, toNamespacedPath(claimed))
  ).rejects.toThrow('already records')
  await linkManagedWorktreeHistory(runtime.parts, selector, toNamespacedPath(former))
  await linkManagedWorktreeHistory(runtime.parts, selector, former)
  await closeTestStores()

  const profile = createStore()
  const reopened = new OrcaRuntimeService(profile)
  const after = await reopened.parts.catalog.showManagedWorktree(selector)
  expect(after.linkedSessionPaths).toEqual([former])
  expect(after.priorWorktreeIds).toEqual(before.priorWorktreeIds)
  expect(owner(after)).toMatchObject({ status: 'current', worktreeId: before.id })
  const search = () =>
    resolveSessionSearchScope(
      { kind: 'workspace', worktreeId: after.id },
      sessionSearchScopeCatalogFromStore(profile, 'local')
    )
  expect(search()).toEqual({ kind: 'resolved', paths: [after.path, former] })
  expect(
    deriveAiVaultScopeSessionPaths(
      after,
      [after, { ...after, id: 'foreign', path: former, hostId: 'ssh:other' }],
      {
        scope: 'workspace',
        projectHostSetupProjection: {
          setups: [{ projectId: 'other', repoId: 'other', hostId: 'ssh:other', path: former }]
        }
      }
    )
  ).toContain(former)

  installSessionSearchScopeCatalogSource(() => sessionSearchScopeCatalogFromStore(profile, 'local'))
  onTestFinished(() => installSessionSearchScopeCatalogSource(null))
  const request = aiVaultChatFolderRequest(session)
  if (!request) {
    throw new Error('Missing folder request')
  }
  const unrelated = { ...request, chatFolder: { cwd: repo.path } }
  expect((await chatFolderNow(unrelated)).chatFolder).toEqual({})
  expect(aiVaultChatFolderRequest({ ...session, executionHostId: 'ssh:other' })).toBeNull()
  const movedTo = (await chatFolderNow(request)).chatFolder?.movedTo
  const startup = buildAiVaultLocalResumeStartup({
    session: { ...session, movedTo },
    embedCwd: false,
    settings: null,
    host: { platform: process.platform, liveShell: undefined, codexHome: null }
  })
  expect(startup.cwd).toBe(join(repo.path, 'src'))
  expect(startup.command).toContain('tui.resume_cwd=current')
  const [hit] = await withMovedChatFolders([session], [], (row) => row)
  expect(hit.movedTo?.resumeCommand).toContain('tui.resume_cwd=current')
  expect(hit.movedTo?.cwd).toBe(startup.cwd)
  await expect(chatFolderNow({ ...request, agent: 'pi' })).rejects.toThrow('agent')
  await rename(join(repo.path, 'src'), join(repo.path, 'renamed'))
  expect((await chatFolderNow(request)).chatFolder?.movedTo?.cwd).toBe(repo.path)
  await mkdir(former)
  await expect(chatFolderNow(request)).rejects.toThrow('folder')
  await rename(former, join(root, 'reused'))
  await rename(repo.path, join(root, 'gone'))
  await expect(chatFolderNow(request)).rejects.toThrow('folder')
  await rename(join(root, 'gone'), repo.path)

  profile.updateFolderWorkspace(folder.id, { folderPath: former })
  profile.updateFolderWorkspace(folder.id, { folderPath: claimed })
  expect(search()).toEqual({ kind: 'resolved', paths: [after.path] })
  await linkManagedWorktreeHistory(reopened.parts, selector, former)
  const replacement = makeRepo({ id: 'replacement', path: former, kind: 'git' })
  const nested = makeRepo({ id: 'nested', path: join(former, 'child'), kind: 'git' })
  profile.addRepo(nested)
  expect(search()).toEqual({ kind: 'resolved', paths: [after.path] })
  profile.removeProjectForHost(nested)
  expect(search()).toEqual({ kind: 'resolved', paths: [after.path] })
  await linkManagedWorktreeHistory(reopened.parts, selector, former)
  expect(search()).toEqual({ kind: 'resolved', paths: [after.path, former] })
  profile.addRepo(replacement)
  expect(search()).toEqual({ kind: 'resolved', paths: [after.path] })
  profile.removeProjectForHost(replacement)
  expect(search()).toEqual({ kind: 'resolved', paths: [after.path] })
  await profile.flushPendingOrThrowAsync({ trackedOnly: true })
  await closeTestStores()
  const restarted = new OrcaRuntimeService(createStore())
  expect(owner(await restarted.parts.catalog.showManagedWorktree(selector))?.status).toBe(
    'unavailable'
  )
})
