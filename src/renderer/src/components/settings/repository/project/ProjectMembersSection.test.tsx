// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'

const toastInfo = vi.fn()
const toastSuccess = vi.fn()

vi.mock('sonner', () => ({
  toast: {
    info: (...args: unknown[]) => toastInfo(...args),
    success: (...args: unknown[]) => toastSuccess(...args)
  }
}))

let mockRepos: Repo[] = []

vi.mock('@/store/index', () => ({
  useAppStore: (selector: (state: { repos: Repo[] }) => unknown) => selector({ repos: mockRepos })
}))

vi.mock('../../../ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({
    children,
    onSelect,
    disabled
  }: {
    children: React.ReactNode
    onSelect?: () => void
    disabled?: boolean
  }) => (
    <button type="button" disabled={disabled} onClick={() => onSelect?.()}>
      {children}
    </button>
  ),
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuSub: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuSubTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuSubContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}))

vi.mock('./ProjectMemberCard', () => ({
  ProjectMemberCard: ({ member }: { member: { displayName: string } }) => (
    <div data-testid="member-card">{member.displayName}</div>
  )
}))

import { ProjectMembersSection } from './ProjectMembersSection'

const scanNested = vi.fn()
const probeMemberPath = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  mockRepos = []
  ;(window as unknown as { api: unknown }).api = {
    repos: { pickFolder: vi.fn() },
    projects: { probeMemberPath },
    projectGroups: { scanNested }
  }
})

afterEach(() => {
  cleanup()
})

describe('ProjectMembersSection', () => {
  it('shows Scan folder for repositories for git-rooted local projects and adds only new nested repos', async () => {
    const anchorRepo: Repo = {
      id: 'repo-root',
      path: '/workspace/root',
      displayName: 'root',
      badgeColor: '#000000',
      addedAt: 1,
      kind: 'git'
    }
    mockRepos = [anchorRepo]
    const project: Project = {
      id: 'proj-1',
      displayName: 'root',
      badgeColor: '#000000',
      kind: 'git',
      sourceRepoIds: ['repo-root'],
      members: [
        {
          id: 'member_repo-root',
          displayName: 'root',
          kind: 'git',
          repoId: 'repo-root',
          sourcePath: '/workspace/root'
        },
        {
          id: 'member_existing',
          displayName: 'tools',
          kind: 'git',
          sourcePath: '/workspace/root/tools/'
        }
      ],
      createdAt: 1,
      updatedAt: 1
    }

    scanNested.mockResolvedValue({
      selectedPath: '/workspace/root',
      selectedPathKind: 'git_repo',
      repos: [
        { path: '/workspace/root/', displayName: 'root', depth: 0 },
        { path: '/workspace/root/tools', displayName: 'tools', depth: 1 },
        { path: '/workspace/root/docs/spec', displayName: 'spec', depth: 2 }
      ],
      truncated: false,
      timedOut: false,
      stopped: false,
      durationMs: 5,
      maxDepth: 3,
      maxRepos: 100,
      timeoutMs: 15_000
    })
    probeMemberPath.mockResolvedValue({
      path: '/workspace/root/docs/spec',
      displayName: 'spec',
      kind: 'git',
      gitRemoteIdentity: {
        canonicalKey: 'github.com/acme/spec',
        remoteName: 'origin',
        remoteUrl: 'https://github.com/acme/spec.git'
      }
    })
    const updateProject = vi.fn().mockResolvedValue(true)

    render(
      <ProjectMembersSection
        repo={anchorRepo}
        project={project}
        updateProject={updateProject}
        forceVisible
      />
    )

    const scanButton = screen.getByRole('button', { name: 'Scan folder for repositories…' })
    expect(scanButton).toBeTruthy()
    fireEvent.click(scanButton)

    await waitFor(() => {
      expect(updateProject).toHaveBeenCalledTimes(1)
    })

    const [, updates] = updateProject.mock.calls[0]
    expect(updates.members).toHaveLength(3)
    expect(updates.members[2]).toMatchObject({
      displayName: 'spec',
      kind: 'git',
      sourcePath: '/workspace/root/docs/spec',
      gitRemoteIdentity: { canonicalKey: 'github.com/acme/spec' }
    })
    expect(toastSuccess).toHaveBeenCalledTimes(1)
  })

  it('does not show success toast when persistMembers fails during re-scan', async () => {
    const anchorRepo: Repo = {
      id: 'repo-root',
      path: '/workspace/root',
      displayName: 'root',
      badgeColor: '#000000',
      addedAt: 1,
      kind: 'git'
    }
    mockRepos = [anchorRepo]
    const project: Project = {
      id: 'proj-1',
      displayName: 'root',
      badgeColor: '#000000',
      kind: 'git',
      sourceRepoIds: ['repo-root'],
      createdAt: 1,
      updatedAt: 1
    }

    scanNested.mockResolvedValue({
      selectedPath: '/workspace/root',
      selectedPathKind: 'git_repo',
      repos: [{ path: '/workspace/root/new-repo', displayName: 'new-repo', depth: 1 }],
      truncated: false,
      timedOut: false,
      stopped: false,
      durationMs: 5,
      maxDepth: 3,
      maxRepos: 100,
      timeoutMs: 15_000
    })
    probeMemberPath.mockResolvedValue(null)
    const updateProject = vi.fn().mockResolvedValue(false)

    render(
      <ProjectMembersSection
        repo={anchorRepo}
        project={project}
        updateProject={updateProject}
        forceVisible
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Scan folder for repositories…' }))

    await waitFor(() => {
      expect(updateProject).toHaveBeenCalledTimes(1)
    })
    expect(toastSuccess).not.toHaveBeenCalled()
  })
})
