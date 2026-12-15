import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import { scanNestedRepos } from './nested-repo-discovery'
import { importNestedAsMultiRepoProject } from './nested-multi-repo-project-import'

const tempDirs: string[] = []

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function initGitRepo(repoPath: string, originUrl?: string, withCommit = false): void {
  execFileSync('git', ['init', '-q'], { cwd: repoPath })
  if (originUrl) {
    execFileSync('git', ['remote', 'add', 'origin', originUrl], { cwd: repoPath })
  }
  if (withCommit) {
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoPath })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoPath })
    execFileSync('git', ['commit', '--allow-empty', '-q', '-m', 'init'], { cwd: repoPath })
  }
}

function createFakeStore(initial?: {
  repos?: Repo[]
  projects?: Project[]
  setups?: ProjectHostSetup[]
}) {
  const repos: Repo[] = [...(initial?.repos ?? [])]
  const projects: Project[] = [...(initial?.projects ?? [])]
  const setups: ProjectHostSetup[] = [...(initial?.setups ?? [])]

  return {
    repos,
    projects,
    setups,
    getRepos: () => repos,
    addRepo: (repo: Repo) => {
      repos.push(repo)
      const projectId = `proj_${repo.id}`
      const now = Date.now()
      projects.push({
        id: projectId,
        displayName: repo.displayName,
        badgeColor: repo.badgeColor,
        kind: repo.kind,
        sourceRepoIds: [repo.id],
        createdAt: now,
        updatedAt: now
      })
      setups.push({
        id: `setup_${repo.id}`,
        projectId,
        hostId: LOCAL_EXECUTION_HOST_ID,
        repoId: repo.id,
        path: repo.path,
        displayName: repo.displayName,
        kind: repo.kind,
        setupState: 'ready',
        setupMethod: repo.projectHostSetupMethod ?? 'imported-existing-folder',
        createdAt: now,
        updatedAt: now
      })
    },
    getProjectHostSetups: () => setups,
    getProjects: () => projects,
    updateProject: (projectId: string, updates: Partial<Project>) => {
      const idx = projects.findIndex((p) => p.id === projectId)
      if (idx !== -1) {
        projects[idx] = { ...projects[idx], ...updates }
      }
      return projects[idx]
    }
  }
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('importNestedAsMultiRepoProject', () => {
  it('creates a git-rooted multi-repo project with gitRemoteIdentity when rootKind is git', async () => {
    const rootDir = await createTempDir('orca-nested-git-root-')
    const toolsDir = path.join(rootDir, 'tools')
    await mkdir(toolsDir, { recursive: true })
    initGitRepo(rootDir, 'https://github.com/acme/root-app.git')
    initGitRepo(toolsDir, 'https://github.com/acme/tools.git')

    const store = createFakeStore()
    const { result, addedRepos } = await importNestedAsMultiRepoProject({
      store,
      parentPath: rootDir,
      projectName: 'Acme Workspace',
      selectedPaths: [toolsDir],
      rejectedPaths: [],
      rootKind: 'git'
    })

    expect(result.importedCount).toBe(1)
    expect(result.failedCount).toBe(0)
    expect(addedRepos).toHaveLength(1)
    const anchor = addedRepos[0]
    expect(anchor.kind).toBe('git')
    expect(anchor.projectHostSetupMethod).toBe('imported-existing-folder')
    expect(anchor.gitRemoteIdentity?.canonicalKey).toBe('github.com/acme/root-app')

    const project = store.projects[0]
    expect(project.displayName).toBe('Acme Workspace')
    expect(project.members).toHaveLength(2)
    expect(project.members?.[0]).toMatchObject({
      repoId: anchor.id,
      kind: 'git',
      gitRemoteIdentity: { canonicalKey: 'github.com/acme/root-app' }
    })
    expect(project.members?.[1]).toMatchObject({
      displayName: 'tools',
      kind: 'git',
      gitRemoteIdentity: { canonicalKey: 'github.com/acme/tools' }
    })
  })

  it('deduplicates existing anchor repo and existing members including the anchor path itself', async () => {
    const rootDir = await createTempDir('orca-nested-dedup-')
    const toolsDir = path.join(rootDir, 'tools')
    const docsDir = path.join(rootDir, 'docs')
    await mkdir(toolsDir, { recursive: true })
    await mkdir(docsDir, { recursive: true })
    initGitRepo(rootDir, 'https://github.com/acme/root-app.git')
    initGitRepo(toolsDir)
    initGitRepo(docsDir)

    const store = createFakeStore()
    const first = await importNestedAsMultiRepoProject({
      store,
      parentPath: rootDir,
      projectName: 'Acme',
      selectedPaths: [toolsDir],
      rejectedPaths: [],
      rootKind: 'git'
    })
    expect(first.addedRepos).toHaveLength(1)

    const second = await importNestedAsMultiRepoProject({
      store,
      parentPath: rootDir,
      projectName: 'Acme',
      selectedPaths: [rootDir, toolsDir, docsDir],
      rejectedPaths: [],
      rootKind: 'git'
    })

    expect(second.addedRepos).toHaveLength(0)
    expect(second.result.alreadyKnownCount).toBe(1)
    expect(second.result.importedCount).toBe(0)
    expect(store.projects[0].members).toHaveLength(3)
    const memberPaths = store.projects[0].members?.map((m) => m.displayName)
    expect(memberPaths).toEqual(['Acme', 'tools', 'docs'])
  })

  it('falls back to folder anchor when parentPath is a plain subfolder inside an ancestor git repo', async () => {
    const ancestorDir = await createTempDir('orca-nested-ancestor-')
    const subDir = path.join(ancestorDir, 'sub-container')
    const childRepoDir = path.join(subDir, 'child-repo')
    await mkdir(childRepoDir, { recursive: true })
    initGitRepo(ancestorDir, 'https://github.com/acme/ancestor.git')
    initGitRepo(childRepoDir)

    const store = createFakeStore()
    const { result, addedRepos } = await importNestedAsMultiRepoProject({
      store,
      parentPath: subDir,
      projectName: 'Sub Container',
      selectedPaths: [childRepoDir],
      rejectedPaths: [],
      rootKind: 'git'
    })

    expect(result.importedCount).toBe(1)
    expect(addedRepos).toHaveLength(1)
    expect(addedRepos[0].kind).toBe('folder')
    expect(addedRepos[0].path).toBe(subDir)
    expect(addedRepos[0].gitRemoteIdentity).toBeUndefined()
    expect(store.projects[0].members?.[0]).toMatchObject({
      kind: 'folder',
      sourcePath: subDir
    })
  })

  it('preserves folder-rooted import behavior when rootKind is omitted or folder', async () => {
    const parentDir = await createTempDir('orca-nested-folder-')
    const childRepoDir = path.join(parentDir, 'service')
    await mkdir(childRepoDir, { recursive: true })
    initGitRepo(childRepoDir)

    const store = createFakeStore()
    const { result, addedRepos } = await importNestedAsMultiRepoProject({
      store,
      parentPath: parentDir,
      projectName: 'Services',
      selectedPaths: [childRepoDir],
      rejectedPaths: []
    })

    expect(result.importedCount).toBe(1)
    expect(addedRepos).toHaveLength(1)
    expect(addedRepos[0].kind).toBe('folder')
    expect(store.projects[0].members).toHaveLength(2)
    expect(store.projects[0].members?.[0].kind).toBe('folder')
    expect(store.projects[0].members?.[1].kind).toBe('git')
  })

  it('preserves a linked worktree checkout as anchor sourcePath while registering the canonical main repo and deduplicating both', async () => {
    const baseDir = await createTempDir('orca-nested-linked-wt-')
    const mainDir = path.join(baseDir, 'main')
    const featureDir = path.join(baseDir, 'feature')
    const toolsDir = path.join(featureDir, 'tools')
    await mkdir(mainDir, { recursive: true })
    initGitRepo(mainDir, 'https://github.com/acme/main-app.git', true)
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'feature', featureDir], { cwd: mainDir })
    await mkdir(toolsDir, { recursive: true })
    initGitRepo(toolsDir, 'https://github.com/acme/tools.git')
    await writeFile(path.join(featureDir, '.gitignore'), 'tools/\n', 'utf8')

    const scan = await scanNestedRepos({ path: featureDir })
    expect(scan.selectedPathKind).toBe('git_repo')
    expect(scan.repos.map((entry) => entry.path)).toEqual([toolsDir])

    const store = createFakeStore()
    const first = await importNestedAsMultiRepoProject({
      store,
      parentPath: scan.selectedPath,
      projectName: 'Feature Project',
      selectedPaths: [mainDir, featureDir, ...scan.repos.map((entry) => entry.path)],
      rejectedPaths: [],
      rootKind: 'git'
    })

    const [mainReal, featureReal, toolsReal] = await Promise.all([
      realpath(mainDir),
      realpath(featureDir),
      realpath(toolsDir)
    ])
    expect(first.addedRepos).toHaveLength(1)
    expect(await realpath(first.addedRepos[0].path)).toBe(mainReal)
    expect(store.projects[0].members).toHaveLength(2)
    expect(store.projects[0].members?.[0]).toMatchObject({
      repoId: first.addedRepos[0].id,
      kind: 'git',
      sourceHostId: LOCAL_EXECUTION_HOST_ID
    })
    expect(await realpath(store.projects[0].members![0].sourcePath!)).toBe(featureReal)
    expect(await realpath(store.projects[0].members![1].sourcePath!)).toBe(toolsReal)

    // Existing anchor member missing or pointing to main gets updated to the selected checkout.
    const docsDir = path.join(featureDir, 'docs')
    await mkdir(docsDir, { recursive: true })
    initGitRepo(docsDir)
    store.updateProject(store.projects[0].id, {
      members: [
        {
          id: `member_${first.addedRepos[0].id}`,
          displayName: 'Feature Project',
          kind: 'git',
          repoId: first.addedRepos[0].id,
          sourcePath: mainReal
        },
        store.projects[0].members![1]
      ]
    })

    const second = await importNestedAsMultiRepoProject({
      store,
      parentPath: featureDir,
      projectName: 'Feature Project',
      selectedPaths: [mainDir, featureDir, docsDir],
      rejectedPaths: [],
      rootKind: 'git'
    })

    expect(second.addedRepos).toHaveLength(0)
    expect(store.projects[0].members).toHaveLength(3)
    expect(store.projects[0].members?.[0]).toMatchObject({
      repoId: first.addedRepos[0].id,
      sourceHostId: LOCAL_EXECUTION_HOST_ID
    })
    expect(await realpath(store.projects[0].members![0].sourcePath!)).toBe(featureReal)
  })
})
