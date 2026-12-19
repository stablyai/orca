// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { makeVisiblePendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation.test-fixture'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import {
  pullRequestPageActionSchema,
  pullRequestPageOpenedSchema
} from '../../../../../shared/telemetry/schemas/telemetry-pull-request-sidebar-event-schemas'
import {
  resolvePullRequestOpenSnapshot,
  toPullRequestOpenProvider,
  toPullRequestTelemetryProvider,
  trackPullRequestPageAction,
  trackPullRequestPageOpened,
  trackPullRequestShortcutOpened
} from './pull-request-sidebar-telemetry'

const telemetryTrackMock = vi.fn((_name: string, _props: Record<string, unknown>) =>
  Promise.resolve(true)
)
const initialStoreState = useAppStore.getState()

const testBot: Bot = {
  id: 'bot-1',
  name: 'Scout',
  hostId: 'local',
  folder: 'scout',
  folderWorkspaceId: 'bot-fw-1',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

const testGroup: BotGroup = {
  id: 'group-1',
  name: 'Crew',
  hostId: 'local',
  revision: 1,
  createdAt: 1,
  folder: 'crew',
  folderWorkspaceId: 'group-fw-1',
  replyMode: { kind: 'mentions' },
  members: []
}

beforeEach(() => {
  telemetryTrackMock.mockClear()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ...window.api,
      telemetryTrack: telemetryTrackMock
    }
  })
})

afterEach(() => {
  publishBots([])
  publishBotGroups([])
  useAppStore.setState(initialStoreState, true)
})

describe('pull-request-sidebar-telemetry', () => {
  it('maps providers to closed telemetry enums', () => {
    expect(toPullRequestTelemetryProvider('github')).toBe('github')
    expect(toPullRequestTelemetryProvider('gitlab')).toBe('gitlab')
    expect(toPullRequestTelemetryProvider('bitbucket')).toBe('other')
    expect(toPullRequestTelemetryProvider('azure-devops')).toBe('other')
    expect(toPullRequestTelemetryProvider('gitea')).toBe('other')
    expect(toPullRequestTelemetryProvider(null)).toBe('other')

    expect(toPullRequestOpenProvider('github')).toBe('github')
    expect(toPullRequestOpenProvider('gitlab')).toBe('gitlab')
    expect(toPullRequestOpenProvider('bitbucket')).toBe('other')
    expect(toPullRequestOpenProvider(null)).toBe('none')
    expect(toPullRequestOpenProvider(undefined)).toBe('none')
  })

  it('emits schema-valid payloads and omits undefined optional keys', () => {
    trackPullRequestPageOpened({
      surface: 'editor_tab',
      source: 'cmd_j',
      has_review: true,
      provider: 'github'
    })
    trackPullRequestPageAction({
      surface: 'sidebar',
      provider: 'bitbucket',
      action: 'copy_branch',
      placement: 'properties'
    })
    trackPullRequestPageAction({
      surface: 'sidebar',
      provider: 'github',
      action: 'merge',
      placement: 'header',
      detail: 'squash'
    })

    expect(telemetryTrackMock).toHaveBeenCalledTimes(3)
    const [openName, openProps] = telemetryTrackMock.mock.calls[0]
    expect(openName).toBe('pull_request_page_opened')
    expect(pullRequestPageOpenedSchema.safeParse(openProps).success).toBe(true)

    const [copyName, copyProps] = telemetryTrackMock.mock.calls[1]
    expect(copyName).toBe('pull_request_page_action')
    expect(copyProps).toEqual({
      surface: 'sidebar',
      provider: 'other',
      action: 'copy_branch',
      placement: 'properties'
    })
    expect('detail' in copyProps).toBe(false)
    expect(pullRequestPageActionSchema.safeParse(copyProps).success).toBe(true)

    const [mergeName, mergeProps] = telemetryTrackMock.mock.calls[2]
    expect(mergeName).toBe('pull_request_page_action')
    expect(mergeProps).toEqual({
      surface: 'sidebar',
      provider: 'github',
      action: 'merge',
      placement: 'header',
      detail: 'squash'
    })
    expect(pullRequestPageActionSchema.safeParse(mergeProps).success).toBe(true)
  })

  it('resolves open snapshot for linked, suppressed, and empty worktrees', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolvePullRequestOpenSnapshot reads only these fields.
    const baseState = {
      activeWorktreeId: 'wt-1',
      repos: [{ id: 'repo-1', path: '/tmp/repo' }],
      worktreesByRepo: {
        'repo-1': [
          {
            id: 'wt-1',
            repoId: 'repo-1',
            branch: 'refs/heads/feat',
            linkedGitLabMR: 42
          },
          {
            id: 'wt-2',
            repoId: 'repo-1',
            branch: 'refs/heads/suppressed',
            linkedPR: null,
            suppressedGitHubPR: 7
          },
          {
            id: 'wt-3',
            repoId: 'repo-1',
            branch: 'refs/heads/gh',
            linkedPR: 19
          }
        ]
      },
      prCache: {},
      hostedReviewCache: {}
    } as unknown as Parameters<typeof resolvePullRequestOpenSnapshot>[0]

    expect(resolvePullRequestOpenSnapshot(baseState, 'wt-1')).toEqual({
      has_review: true,
      provider: 'gitlab'
    })
    expect(resolvePullRequestOpenSnapshot(baseState, 'wt-2')).toEqual({
      has_review: false,
      provider: 'none'
    })
    expect(resolvePullRequestOpenSnapshot(baseState, 'wt-3')).toEqual({
      has_review: true,
      provider: 'github'
    })
    expect(resolvePullRequestOpenSnapshot(baseState, null)).toEqual({
      has_review: false,
      provider: 'none'
    })
  })

  it('records shortcut opens only when checks is visible and opening in a git worktree', () => {
    const gitRepo = { id: 'repo-git', path: '/tmp/repo', kind: 'git' as const }
    const folderRepo = { id: 'repo-folder', path: '/tmp/folder', kind: 'folder' as const }
    const gitWorktree = {
      id: 'wt-git',
      repoId: 'repo-git',
      branch: 'refs/heads/feat',
      linkedPR: 19
    }
    const folderWorktree = {
      id: 'wt-folder',
      repoId: 'repo-folder',
      branch: ''
    }

    const setShortcutStore = (overrides: Record<string, unknown>): void => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seeds only the store fields read by shortcut visibility and snapshot resolution.
      useAppStore.setState({
        activeView: 'terminal',
        activeWorktreeId: 'wt-git',
        activeRepoId: 'repo-git',
        activePendingCreationId: null,
        pendingWorktreeCreations: {},
        rightSidebarOpen: false,
        rightSidebarEffectiveTab: null,
        repos: [gitRepo, folderRepo],
        worktreesByRepo: {
          'repo-git': [gitWorktree],
          'repo-folder': [folderWorktree]
        },
        prCache: {},
        hostedReviewCache: {},
        ...overrides
      } as unknown as Partial<ReturnType<typeof useAppStore.getState>>)
    }

    // Skips folder workspaces.
    setShortcutStore({ activeWorktreeId: 'folder:fw-1', activeRepoId: null })
    trackPullRequestShortcutOpened()
    expect(telemetryTrackMock).not.toHaveBeenCalled()

    // Skips non-git folder repos.
    setShortcutStore({ activeWorktreeId: 'wt-folder', activeRepoId: 'repo-folder' })
    trackPullRequestShortcutOpened()
    expect(telemetryTrackMock).not.toHaveBeenCalled()

    // Skips bot pages and group homes.
    publishBots([testBot])
    setShortcutStore({ activeWorktreeId: 'folder:bot-fw-1', activeRepoId: null })
    trackPullRequestShortcutOpened()
    expect(telemetryTrackMock).not.toHaveBeenCalled()

    publishBotGroups([testGroup])
    setShortcutStore({ activeWorktreeId: 'folder:group-fw-1', activeRepoId: null })
    trackPullRequestShortcutOpened()
    expect(telemetryTrackMock).not.toHaveBeenCalled()

    // Skips while workspace-creation surface is active (even with a git worktree underneath).
    setShortcutStore({
      rightSidebarOpen: true,
      rightSidebarEffectiveTab: null,
      pendingWorktreeCreations: { c1: makeVisiblePendingWorktreeCreation('c1') },
      activePendingCreationId: 'c1'
    })
    trackPullRequestShortcutOpened()
    expect(telemetryTrackMock).not.toHaveBeenCalled()

    // Skips when checks is already open and active.
    setShortcutStore({ rightSidebarOpen: true, rightSidebarEffectiveTab: 'checks' })
    trackPullRequestShortcutOpened()
    expect(telemetryTrackMock).not.toHaveBeenCalled()

    // Records when opening checks in a git worktree (sidebar closed, or switching from another tab).
    setShortcutStore({ rightSidebarOpen: false, rightSidebarEffectiveTab: null })
    trackPullRequestShortcutOpened()
    expect(telemetryTrackMock).toHaveBeenCalledTimes(1)
    expect(telemetryTrackMock).toHaveBeenLastCalledWith('pull_request_page_opened', {
      surface: 'sidebar',
      source: 'shortcut',
      has_review: true,
      provider: 'github'
    })

    setShortcutStore({ rightSidebarOpen: true, rightSidebarEffectiveTab: 'explorer' })
    trackPullRequestShortcutOpened()
    expect(telemetryTrackMock).toHaveBeenCalledTimes(2)
  })
})
