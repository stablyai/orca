// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { PRCheckDetail } from '../../../../../shared/github/checks/check-types'
import {
  pullRequestPageActionSchema,
  pullRequestPageOpenedSchema
} from '../../../../../shared/telemetry/schemas/telemetry-pull-request-sidebar-event-schemas'
import { ChecksPropertyRow } from './presentation/pull-request-checks-property-row'
import {
  PullRequestSurfaceProvider,
  resolvePullRequestOpenSnapshot,
  toPullRequestOpenProvider,
  toPullRequestTelemetryProvider,
  trackPullRequestPageAction,
  trackPullRequestPageOpened
} from './pull-request-sidebar-telemetry'

const telemetryTrackMock = vi.fn((_name: string, _props: Record<string, unknown>) =>
  Promise.resolve(true)
)

type RowModel = Parameters<typeof ChecksPropertyRow>[0]['model']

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

afterEach(cleanup)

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

  it('fires checks_list_expanded and check_log_expanded only on false -> true with the active surface', () => {
    const sampleCheck: PRCheckDetail = {
      name: 'ci',
      status: 'completed',
      conclusion: 'failure',
      url: null,
      checkRunId: 1
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ChecksPropertyRow reads only these fields.
    const model = {
      checks: [sampleCheck],
      gitLabPipelineCheck: null,
      checksError: null,
      manualRefreshError: null,
      checksLoaded: true,
      checksLoading: false,
      stateRequestKey: 'review-1',
      handleLoadCheckDetails: vi.fn(async () => null),
      activeWorktreeId: null,
      activeReview: { provider: 'github' },
      repo: null,
      pr: null,
      getGitLabProjectRef: () => null,
      handleRefresh: vi.fn()
    } as unknown as RowModel

    render(
      <TooltipProvider>
        <PullRequestSurfaceProvider surface="editor_tab">
          <ChecksPropertyRow model={model} coldChecks={false} />
        </PullRequestSurfaceProvider>
      </TooltipProvider>
    )

    const listTrigger = screen.getByRole('button', { expanded: false })
    // Expand checks list (false -> true): should emit once.
    fireEvent.click(listTrigger)
    expect(telemetryTrackMock).toHaveBeenCalledTimes(1)
    expect(telemetryTrackMock).toHaveBeenLastCalledWith('pull_request_page_action', {
      surface: 'editor_tab',
      provider: 'github',
      action: 'checks_list_expanded',
      placement: 'checks_drawer'
    })

    // Expand check log (false -> true): should emit once.
    const checkRowButton = screen.getByRole('button', { name: 'ci' })
    fireEvent.click(checkRowButton)
    expect(telemetryTrackMock).toHaveBeenCalledTimes(2)
    expect(telemetryTrackMock).toHaveBeenLastCalledWith('pull_request_page_action', {
      surface: 'editor_tab',
      provider: 'github',
      action: 'check_log_expanded',
      placement: 'checks_drawer'
    })

    // Collapse check log (true -> false): must NOT emit.
    fireEvent.click(checkRowButton)
    expect(telemetryTrackMock).toHaveBeenCalledTimes(2)

    // Collapse checks list (true -> false): must NOT emit.
    fireEvent.click(listTrigger)
    expect(telemetryTrackMock).toHaveBeenCalledTimes(2)
  })
})
