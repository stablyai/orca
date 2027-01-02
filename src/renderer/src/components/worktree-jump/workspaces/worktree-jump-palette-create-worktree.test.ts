import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import { buildTaskSourceContextFromRepo } from '#shared/work-items/task-source-context'
import { openCmdJTask } from '@/components/cmd-j/task-search-activation'
import { PendingWorkspaceEmojiShortcodes } from '@/lib/workspace/display/pending-workspace-emoji-shortcodes'
import { CREATE_WORKTREE_ITEM_ID } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import { useAppStore } from '@/store/index'
import { createWorktreeJumpPaletteWorktreeHandler } from './worktree-jump-palette-create-worktree'
import type { WorktreeJumpPaletteCreateWorktreeInput } from './worktree-jump-palette-create-worktree-input'

const DEAD_RUNTIME_HOST = toRuntimeExecutionHostId('removed-env')

function makeRepo(overrides: Partial<Repo> & Pick<Repo, 'id' | 'path'>): Repo {
  return {
    displayName: overrides.id,
    badgeColor: '#666666',
    addedAt: 1,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    ...overrides
  }
}

function makeSetup(
  overrides: Partial<ProjectHostSetup> &
    Pick<ProjectHostSetup, 'id' | 'projectId' | 'hostId' | 'repoId' | 'path'>
): ProjectHostSetup {
  return {
    displayName: overrides.repoId,
    setupState: 'ready',
    setupMethod: 'imported-existing-folder',
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

const apiRepo = makeRepo({
  id: 'repo-api',
  path: '/Users/dev/api',
  displayName: 'API'
})

const homeRepo = makeRepo({
  id: 'repo-home',
  path: '/Users/dev/home-repo',
  displayName: 'Home Repo'
})

const removedRuntimeRepo = makeRepo({
  id: 'repo-removed-runtime',
  path: '/srv/home-repo',
  displayName: 'Removed Runtime Repo',
  executionHostId: DEAD_RUNTIME_HOST
})

const homeSetup = makeSetup({
  id: 'setup-home',
  projectId: 'project-home',
  hostId: LOCAL_EXECUTION_HOST_ID,
  repoId: homeRepo.id,
  path: homeRepo.path
})

const apiIssue: GitHubWorkItem = {
  id: 'issue-123',
  type: 'issue',
  number: 123,
  title: 'Support default project',
  url: 'https://github.com/acme/api/issues/123',
  state: 'open',
  author: 'octocat',
  labels: [],
  updatedAt: '2026-01-01T00:00:00Z',
  repoId: apiRepo.id
}

const apiPr: GitHubWorkItem = {
  id: 'pr-123',
  type: 'pr',
  number: 123,
  title: 'Implement feature',
  url: 'https://github.com/acme/api/pull/123',
  state: 'open',
  author: 'octocat',
  labels: [],
  updatedAt: '2026-01-01T00:00:00Z',
  repoId: apiRepo.id
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve()
  }
}

function createHandlerInput(args: {
  query: string
  repos: readonly Repo[]
  openModal: WorktreeJumpPaletteCreateWorktreeInput['openModal']
  prefetchCreateWorkspaceBaseForComposer?: WorktreeJumpPaletteCreateWorktreeInput['prefetchCreateWorkspaceBaseForComposer']
  currentGitHubWorkItemPreview?: WorktreeJumpPaletteCreateWorktreeInput['currentGitHubWorkItemPreview']
  githubLookupRef?: WorktreeJumpPaletteCreateWorktreeInput['githubLookupRef']
}): WorktreeJumpPaletteCreateWorktreeInput {
  const openSession = { openedAt: 1 }
  useAppStore.setState({
    activeModal: 'worktree-palette',
    modalData: openSession
  })
  return {
    workspaces: [],
    openSession,
    dismissForSelection: () => {
      useAppStore.setState({ activeModal: 'none', modalData: undefined })
    },
    createLookupGuard: {
      start: () => 1,
      isCurrent: (token: number) => token === 1,
      invalidate: () => {}
    },
    createWorktreeName: args.query,
    currentGitHubWorkItemPreview: args.currentGitHubWorkItemPreview ?? null,
    focusFallbackSurface: () => {},
    githubLookupRef: args.githubLookupRef ?? { current: null },
    liveQueryRef: { current: args.query },
    linearIssueUrlIntent: null,
    linearLookupRef: { current: null },
    openModal: args.openModal,
    pendingShortcodes: new PendingWorkspaceEmojiShortcodes(),
    prefetchCreateWorkspaceBaseForComposer: args.prefetchCreateWorkspaceBaseForComposer ?? vi.fn(),
    preserveCreateLookupOnCloseRef: { current: false },
    recordFeatureInteraction: vi.fn(),
    repoMap: new Map(args.repos.map((repo) => [repo.id, repo])),
    explicitSelectionRef: {
      current: { query: args.query, itemId: CREATE_WORKTREE_ITEM_ID }
    },
    taskSourceUrl: null,
    taskUrlCreatePreview: null
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('Cmd+J and Jump Palette unactionable default host fallback', () => {
  it('falls back to the issue own repo in Cmd+J when the saved default repo sits on a removed host', async () => {
    const openModal = vi.fn()
    useAppStore.setState({
      repos: [apiRepo, removedRuntimeRepo],
      projectHostSetups: [],
      runtimeEnvironments: [],
      settings: createGlobalSettingsFixture({
        defaultGitHubIssueRepoId: removedRuntimeRepo.id
      }),
      openModal
    })
    const sourceContext = buildTaskSourceContextFromRepo({
      provider: 'github',
      projectId: apiRepo.id,
      repo: apiRepo
    })
    if (!sourceContext) {
      throw new Error('Expected source context for apiRepo')
    }

    openCmdJTask(
      {
        id: 'github:issue-123',
        title: apiIssue.title,
        identifier: '#123',
        status: 'open',
        hostLabel: 'Local',
        task: { provider: 'github', issue: apiIssue },
        sourceContext,
        initialRepoId: apiRepo.id
      },
      true
    )
    await flushMicrotasks()

    expect(openModal).toHaveBeenCalledWith(
      'new-workspace-composer',
      expect.objectContaining({
        initialRepoId: apiRepo.id
      })
    )
    const payload = openModal.mock.calls[0]?.[1]
    expect(payload).not.toHaveProperty('initialWorkspaceTarget')
  })

  it('falls back to the issue own repo in Jump Palette URL start when the saved default sits on a removed host', async () => {
    const openModal = vi.fn()
    const sourceContext = buildTaskSourceContextFromRepo({
      provider: 'github',
      projectId: apiRepo.id,
      repo: apiRepo
    })
    useAppStore.setState({
      repos: [apiRepo, removedRuntimeRepo],
      projectHostSetups: [],
      runtimeEnvironments: [],
      settings: createGlobalSettingsFixture({
        defaultGitHubIssueRepoId: removedRuntimeRepo.id
      })
    })
    const query = apiIssue.url
    const preview = {
      query,
      loading: false,
      item: apiIssue,
      initialRepoId: apiRepo.id,
      sourceContext
    }
    const handler = createWorktreeJumpPaletteWorktreeHandler(
      createHandlerInput({
        query,
        repos: [apiRepo, removedRuntimeRepo],
        openModal,
        currentGitHubWorkItemPreview: preview,
        githubLookupRef: { current: { query, promise: Promise.resolve(preview) } }
      })
    )

    handler()
    await flushMicrotasks()

    expect(openModal).toHaveBeenCalledWith(
      'new-workspace-composer',
      expect.objectContaining({
        initialRepoId: apiRepo.id
      })
    )
    const payload = openModal.mock.calls[0]?.[1]
    expect(payload).not.toHaveProperty('initialWorkspaceTarget')
  })
})

describe('Jump Palette numeric #123 lookup default project routing', () => {
  it('keeps lookup scoped to repo A and routes a resolved GitHub issue to configured default project B', async () => {
    const openModal = vi.fn()
    const prefetch = vi.fn()
    const workItemLookup = vi.fn().mockResolvedValue(apiIssue)
    vi.stubGlobal('window', {
      api: { gh: { workItem: workItemLookup } }
    })
    useAppStore.setState({
      activeRepoId: apiRepo.id,
      repos: [apiRepo, homeRepo],
      projectHostSetups: [homeSetup],
      settings: createGlobalSettingsFixture({
        defaultGitHubIssueRepoId: homeRepo.id
      })
    })

    const handler = createWorktreeJumpPaletteWorktreeHandler(
      createHandlerInput({
        query: '#123',
        repos: [apiRepo, homeRepo],
        openModal,
        prefetchCreateWorkspaceBaseForComposer: prefetch
      })
    )

    handler()

    await vi.waitFor(() => {
      expect(openModal).toHaveBeenCalledTimes(1)
    })
    expect(workItemLookup).toHaveBeenCalledWith(
      expect.objectContaining({
        repoPath: apiRepo.path,
        repoId: apiRepo.id,
        number: 123
      })
    )
    expect(openModal).toHaveBeenCalledWith(
      'new-workspace-composer',
      expect.objectContaining({
        initialRepoId: homeRepo.id,
        initialWorkspaceTarget: {
          projectId: 'project-home',
          hostId: LOCAL_EXECUTION_HOST_ID,
          projectHostSetupId: 'setup-home'
        },
        linkedWorkItem: expect.objectContaining({
          provider: 'github',
          type: 'issue',
          number: 123,
          url: apiIssue.url,
          repoId: apiRepo.id
        })
      })
    )
  })

  it('keeps numeric #123 pull requests and failed lookups on active repo A', async () => {
    const openModal = vi.fn()
    const workItemLookup = vi.fn().mockResolvedValueOnce(apiPr).mockResolvedValueOnce(null)
    vi.stubGlobal('window', {
      api: { gh: { workItem: workItemLookup } }
    })
    useAppStore.setState({
      activeRepoId: apiRepo.id,
      repos: [apiRepo, homeRepo],
      projectHostSetups: [homeSetup],
      settings: createGlobalSettingsFixture({
        defaultGitHubIssueRepoId: homeRepo.id
      })
    })

    const prHandler = createWorktreeJumpPaletteWorktreeHandler(
      createHandlerInput({
        query: '#123',
        repos: [apiRepo, homeRepo],
        openModal
      })
    )
    prHandler()

    await vi.waitFor(() => {
      expect(openModal).toHaveBeenCalledTimes(1)
    })
    expect(openModal).toHaveBeenNthCalledWith(
      1,
      'new-workspace-composer',
      expect.objectContaining({
        initialRepoId: apiRepo.id,
        linkedWorkItem: expect.objectContaining({
          type: 'pr',
          number: 123
        })
      })
    )
    expect(openModal.mock.calls[0]?.[1]).not.toHaveProperty('initialWorkspaceTarget')

    const missingHandler = createWorktreeJumpPaletteWorktreeHandler(
      createHandlerInput({
        query: '#999',
        repos: [apiRepo, homeRepo],
        openModal
      })
    )
    missingHandler()

    await vi.waitFor(() => {
      expect(openModal).toHaveBeenCalledTimes(2)
    })
    expect(openModal).toHaveBeenNthCalledWith(
      2,
      'new-workspace-composer',
      expect.objectContaining({
        initialRepoId: apiRepo.id,
        prefilledName: '#999'
      })
    )
    expect(openModal.mock.calls[1]?.[1]).not.toHaveProperty('linkedWorkItem')
  })

  it('falls back to active repo A on numeric #123 lookup when the saved default sits on a removed host', async () => {
    const openModal = vi.fn()
    const workItemLookup = vi.fn().mockResolvedValue(apiIssue)
    vi.stubGlobal('window', {
      api: { gh: { workItem: workItemLookup } }
    })
    useAppStore.setState({
      activeRepoId: apiRepo.id,
      repos: [apiRepo, removedRuntimeRepo],
      projectHostSetups: [],
      runtimeEnvironments: [],
      settings: createGlobalSettingsFixture({
        defaultGitHubIssueRepoId: removedRuntimeRepo.id
      })
    })

    const handler = createWorktreeJumpPaletteWorktreeHandler(
      createHandlerInput({
        query: '#123',
        repos: [apiRepo, removedRuntimeRepo],
        openModal
      })
    )
    handler()

    await vi.waitFor(() => {
      expect(openModal).toHaveBeenCalledTimes(1)
    })
    expect(openModal).toHaveBeenCalledWith(
      'new-workspace-composer',
      expect.objectContaining({
        initialRepoId: apiRepo.id
      })
    )
    expect(openModal.mock.calls[0]?.[1]).not.toHaveProperty('initialWorkspaceTarget')
  })
})
