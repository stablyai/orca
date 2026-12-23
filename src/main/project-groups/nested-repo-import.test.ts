import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import { createProjectGroup } from '../../shared/project/groups/project-groups'
import type { Project, ProjectHostSetup, ProjectMember } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import { createNestedProjectGroupResolver } from './nested-repo-import'
import { importNestedAsMultiRepoProject } from './nested-multi-repo-project-import'

function importGroups(parentPath: string, repoPaths: string[]): ProjectGroup[] {
  const resolver = createNestedProjectGroupResolver({
    parentPath,
    groupName: '',
    mode: 'group',
    repoPaths,
    createGroup: (input) => createProjectGroup({ ...input, tabOrder: 0 })
  })
  for (const repoPath of repoPaths) {
    resolver.getGroupForRepo(repoPath)
  }
  return resolver.getCreatedGroups()
}

describe('createNestedProjectGroupResolver folder paths', () => {
  it('names a POSIX folder group after the folder, keeping a literal backslash', () => {
    const groups = importGroups('/work/client\\v2', ['/work/client\\v2/apps/api'])
    expect(groups.map((group) => [group.name, group.parentPath])).toEqual([
      ['client\\v2', '/work/client\\v2']
    ])
  })

  it('keeps a literal backslash in a POSIX folder scope instead of splitting it', () => {
    const groups = importGroups('/work/parent', [
      '/work/parent/client\\v2/api',
      '/work/parent/client\\v2/web'
    ])
    expect(groups.map((group) => [group.name, group.parentPath])).toEqual([
      ['parent', '/work/parent'],
      ['client\\v2', '/work/parent/client\\v2']
    ])
  })

  it('still folds separators for a Windows-spelled folder', () => {
    const groups = importGroups('C:\\work\\client', ['C:\\work\\client\\apps\\api'])
    expect(groups.map((group) => [group.name, group.parentPath])).toEqual([
      ['client', 'C:/work/client']
    ])
  })
})

describe('importNestedAsMultiRepoProject deduplication (#78273)', () => {
  it('does not duplicate a repoId-only member without sourcePath across path spellings', async () => {
    const parentPath = mkdtempSync(path.join(tmpdir(), 'orca-78273-'))
    const appAPath = path.join(parentPath, 'app-a')
    try {
      mkdirSync(appAPath)
      execFileSync('git', ['init', appAPath], { stdio: 'ignore' })
      const anchorRepo: Repo = {
        id: 'anchor-1',
        path: parentPath,
        displayName: 'parent',
        badgeColor: '#000000',
        addedAt: 0,
        kind: 'folder'
      }
      const existingRepoA: Repo = {
        id: 'repo-a',
        path: appAPath.replaceAll('\\', '/'),
        displayName: 'app-a',
        badgeColor: '#000000',
        addedAt: 0
      }
      const setup: ProjectHostSetup = {
        id: 'setup-1',
        projectId: 'proj-1',
        repoId: anchorRepo.id,
        hostId: 'local',
        path: parentPath,
        displayName: 'parent',
        setupState: 'ready',
        setupMethod: 'imported-existing-folder',
        createdAt: 0,
        updatedAt: 0
      }
      const project: Project = {
        id: 'proj-1',
        displayName: 'parent',
        badgeColor: '#000000',
        sourceRepoIds: [anchorRepo.id],
        members: [{ id: 'member_repo-a', displayName: 'app-a', kind: 'git', repoId: 'repo-a' }],
        createdAt: 0,
        updatedAt: 0
      }
      let savedMembers: ProjectMember[] | undefined
      const updateProject = vi.fn((_id: string, updates: { members?: ProjectMember[] }) => {
        savedMembers = updates.members
        return { ...project, ...updates }
      })
      await importNestedAsMultiRepoProject({
        store: {
          getRepos: () => [anchorRepo, existingRepoA],
          addRepo: vi.fn(),
          getProjectHostSetups: () => [setup],
          getProjects: () => [project],
          updateProject
        },
        parentPath,
        projectName: 'parent',
        selectedPaths: [appAPath],
        rejectedPaths: []
      })
      expect(updateProject).toHaveBeenCalledTimes(1)
      expect(savedMembers?.filter((member) => member.repoId === 'repo-a')).toHaveLength(1)
    } finally {
      rmSync(parentPath, { recursive: true, force: true })
    }
  })

  it('upgrades an existing plain-folder child member to git in place without duplicating it', async () => {
    const parentPath = mkdtempSync(path.join(tmpdir(), 'orca-78273-upgrade-'))
    const appAPath = path.join(parentPath, 'app-a')
    try {
      mkdirSync(appAPath)
      execFileSync('git', ['init', appAPath], { stdio: 'ignore' })
      const anchorRepo: Repo = {
        id: 'anchor-1',
        path: parentPath,
        displayName: 'parent',
        badgeColor: '#000000',
        addedAt: 0,
        kind: 'folder'
      }
      const existingRepoA: Repo = {
        id: 'repo-a',
        path: appAPath.replaceAll('\\', '/'),
        displayName: 'app-a',
        badgeColor: '#000000',
        addedAt: 0
      }
      const setup: ProjectHostSetup = {
        id: 'setup-1',
        projectId: 'proj-1',
        repoId: anchorRepo.id,
        hostId: 'local',
        path: parentPath,
        displayName: 'parent',
        setupState: 'ready',
        setupMethod: 'imported-existing-folder',
        createdAt: 0,
        updatedAt: 0
      }
      let currentMembers: ProjectMember[] = [
        { id: 'member_repo-a', displayName: 'app-a', kind: 'folder', repoId: 'repo-a' }
      ]
      const project: Project = {
        id: 'proj-1',
        displayName: 'parent',
        badgeColor: '#000000',
        sourceRepoIds: [anchorRepo.id],
        members: currentMembers,
        createdAt: 0,
        updatedAt: 0
      }
      const updateProject = vi.fn((_id: string, updates: { members?: ProjectMember[] }) => {
        currentMembers = updates.members ?? currentMembers
        return { ...project, members: currentMembers }
      })
      const runImport = () =>
        importNestedAsMultiRepoProject({
          store: {
            getRepos: () => [anchorRepo, existingRepoA],
            addRepo: vi.fn(),
            getProjectHostSetups: () => [setup],
            getProjects: () => [{ ...project, members: currentMembers }],
            updateProject
          },
          parentPath,
          projectName: 'parent',
          selectedPaths: [appAPath],
          rejectedPaths: []
        })

      await runImport()
      await runImport()
      const childMembers = currentMembers.filter((member) => member.repoId === 'repo-a')
      expect(childMembers).toHaveLength(1)
      expect(childMembers[0]?.kind).toBe('git')
      expect(childMembers[0]?.sourcePath).toBe(appAPath.replaceAll('\\', '/'))
    } finally {
      rmSync(parentPath, { recursive: true, force: true })
    }
  })

  it('upgrades an existing path-only member naming parentPath instead of unshifting a duplicate anchor', async () => {
    const parentPath = mkdtempSync(path.join(tmpdir(), 'orca-78273-anchor-'))
    const appAPath = path.join(parentPath, 'app-a')
    try {
      mkdirSync(appAPath)
      execFileSync('git', ['init', appAPath], { stdio: 'ignore' })
      const alternateParentSpelling =
        process.platform === 'win32'
          ? `${parentPath.replaceAll('\\', '/').toLowerCase()}/`
          : `${parentPath}/`
      const anchorRepo: Repo = {
        id: 'anchor-1',
        path: parentPath,
        displayName: 'parent',
        badgeColor: '#000000',
        addedAt: 0,
        kind: 'folder'
      }
      const setup: ProjectHostSetup = {
        id: 'setup-1',
        projectId: 'proj-1',
        repoId: anchorRepo.id,
        hostId: 'local',
        path: parentPath,
        displayName: 'parent',
        setupState: 'ready',
        setupMethod: 'imported-existing-folder',
        createdAt: 0,
        updatedAt: 0
      }
      const project: Project = {
        id: 'proj-1',
        displayName: 'parent',
        badgeColor: '#000000',
        sourceRepoIds: [anchorRepo.id],
        members: [
          {
            id: 'member_legacy_anchor',
            displayName: 'parent',
            kind: 'folder',
            sourcePath: alternateParentSpelling
          }
        ],
        createdAt: 0,
        updatedAt: 0
      }
      let savedMembers: ProjectMember[] | undefined
      const updateProject = vi.fn((_id: string, updates: { members?: ProjectMember[] }) => {
        savedMembers = updates.members
        return { ...project, ...updates }
      })
      await importNestedAsMultiRepoProject({
        store: {
          getRepos: () => [anchorRepo],
          addRepo: vi.fn(),
          getProjectHostSetups: () => [setup],
          getProjects: () => [project],
          updateProject
        },
        parentPath,
        projectName: 'parent',
        selectedPaths: [appAPath],
        rejectedPaths: []
      })
      expect(savedMembers).toHaveLength(2)
      expect(savedMembers?.filter((member) => member.repoId === anchorRepo.id)).toHaveLength(1)
      expect(savedMembers?.[0]?.id).toBe('member_legacy_anchor')
      expect(savedMembers?.[0]?.repoId).toBe(anchorRepo.id)
    } finally {
      rmSync(parentPath, { recursive: true, force: true })
    }
  })
})
