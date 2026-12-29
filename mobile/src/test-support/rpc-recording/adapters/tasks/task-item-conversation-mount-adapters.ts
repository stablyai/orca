import type * as GithubReplyMergeModule from '../../../../tasks/item-detail/use-mobile-tasks-github-reply-merge-actions'
import type * as HostedCommentReviewModule from '../../../../tasks/item-detail/use-mobile-tasks-hosted-comment-review-actions'
import {
  useTaskActionMountOwners,
  type TaskActionObservedField
} from '../../react-mounting/task-action-mount-owners'
import { hookMount, performHookAction } from '../../react-mounting/hook-mount'
import { observableModel, projectObservable } from '../../react-mounting/observable-model'
import type {
  MountAdapter,
  MountContext,
  MountedOperation
} from '../../scenarios/recording-scenario'
import type { operationModuleLoader } from '../../module-mounting/operation-module-loader'
import { mountFixture } from '../../react-mounting/recorder-fixture-shape'

const REPO_ID = 'repo-1'

const GITHUB_PR_ITEM = {
  provider: 'github',
  title: 'A pull request',
  source: {
    id: 'github:pr:12',
    url: 'https://github.com/owner/repo/pull/12',
    prRepo: { owner: 'owner', repo: 'repo', host: 'github.com' },
    repoId: REPO_ID,
    number: 12,
    type: 'pr',
    state: 'open',
    labels: ['bug'],
    reviewRequests: [],
    latestReviews: [],
    reviewDecision: null
  }
} as const

const GITHUB_ISSUE_ITEM = {
  provider: 'github',
  title: 'An issue',
  source: {
    id: 'github:issue:9',
    url: 'https://github.com/owner/repo/issues/9',
    repoId: REPO_ID,
    number: 9,
    type: 'issue',
    state: 'open',
    labels: ['bug'],
    reviewRequests: []
  }
} as const

const GITLAB_ISSUE_ITEM = {
  provider: 'gitlab',
  title: 'A GitLab issue',
  source: {
    id: 'gitlab:issue:4',
    repoId: REPO_ID,
    number: 4,
    type: 'issue',
    state: 'opened',
    labels: ['bug'],
    projectRef: { host: 'gitlab.com', path: 'group/project' }
  }
} as const

const GITLAB_MR_ITEM = {
  provider: 'gitlab',
  title: 'A merge request',
  source: {
    id: 'gitlab:mr:7',
    repoId: REPO_ID,
    number: 7,
    type: 'mr',
    state: 'opened',
    labels: [],
    projectRef: { host: 'gitlab.com', path: 'group/project' }
  }
} as const

const LINEAR_ITEM = {
  provider: 'linear',
  title: 'A Linear issue',
  source: {
    id: 'issue-1',
    workspaceId: 'linear-workspace',
    identifier: 'ENG-1',
    workspaceName: 'Workspace',
    url: '',
    description: '',
    labels: [],
    priority: 0,
    updatedAt: '2020-01-01T00:00:00.000Z',
    state: { name: 'Todo', type: 'unstarted', color: '#000000' },
    team: { id: 'team-1', key: 'ENG', name: 'Engineering', workspaceId: 'linear-workspace' },
    project: null,
    subIssues: []
  }
} as const

const REVIEW_COMMENT = {
  id: 501,
  author: 'octocat',
  body: 'please fix',
  createdAt: '2020-01-01T00:00:00.000Z',
  path: 'src/index.ts',
  line: 12,
  threadId: 'thread-1',
  isResolved: false
} as const

const ISSUE_COMMENT = {
  id: 'comment-2',
  author: 'octocat',
  body: 'a thought',
  createdAt: '2020-01-01T00:00:00.000Z'
} as const

const DETAIL_FILE = {
  path: 'src/index.ts',
  oldPath: undefined,
  status: 'modified',
  additions: 2,
  deletions: 1,
  viewerViewedState: 'UNVIEWED'
} as const

function githubDetailPayload(): Record<string, unknown> {
  return {
    provider: 'github',
    body: 'body',
    comments: [REVIEW_COMMENT, ISSUE_COMMENT],
    labels: ['bug'],
    assignees: ['octocat'],
    reviewDecision: null,
    reviewRequests: [],
    latestReviews: [],
    headSha: 'head-sha',
    baseSha: 'base-sha',
    pullRequestId: 'PR_kwDO',
    checks: [],
    files: [DETAIL_FILE]
  }
}

function gitlabDetailPayload(): Record<string, unknown> {
  return {
    provider: 'gitlab',
    body: 'body',
    comments: [ISSUE_COMMENT],
    labels: ['bug'],
    assignees: [],
    pipelineJobs: []
  }
}

type ModelHookSpec<Actions> = {
  /** Called inside the render body, so a hook that throws is recorded as a mount failure. */
  readonly useHook: (model: never) => Actions
  readonly fixture: Record<string, unknown>
  readonly observedFields?: readonly TaskActionObservedField[]
  readonly actions: (context: {
    /** A getter, not a value: an action that re-renders first needs the rebuilt callbacks. */
    readonly actions: () => Actions
    readonly model: Record<string, unknown>
    readonly update: () => void
  }) => Record<string, (args: Record<string, unknown>) => unknown>
  readonly state: (model: Record<string, unknown>) => Record<string, unknown>
}

function mountModelHook<Actions>(
  modules: ReturnType<typeof operationModuleLoader>,
  context: MountContext,
  spec: ModelHookSpec<Actions>
): MountedOperation {
  const model = observableModel(context, { client: context.client, ...spec.fixture })
  let actions!: Actions
  const hook = hookMount(() => {
    useTaskActionMountOwners(modules, context, model, spec.fixture, spec.observedFields)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recorder supplies every member the hook reads.
    actions = spec.useHook(model as unknown as never)
  })
  return {
    action(name, args) {
      if (name === 'mount') {
        return hook.mount()
      }
      if (name === 'update') {
        return hook.update()
      }
      const step = spec.actions({
        actions: () => actions,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the proxy is the fixture record the spec declared.
        model: model as unknown as Record<string, unknown>,
        update: hook.update
      })[name]
      if (!step) {
        throw new Error(`Unknown action: ${name}`)
      }
      return performHookAction(() => step(args))
    },
    state: () => projectObservable(spec.state(model)),
    dispose: hook.unmount
  }
}

export function taskItemConversationMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  function commentReview(item: Record<string, unknown>, payload: Record<string, unknown>) {
    return (context: Parameters<MountAdapter>[0]) =>
      mountModelHook(modules, context, {
        useHook: (
          model: Parameters<
            typeof HostedCommentReviewModule.useMobileTasksHostedCommentReviewActions
          >[0]
        ) =>
          modules
            .load<typeof HostedCommentReviewModule>(
              'mobile/src/tasks/item-detail/use-mobile-tasks-hosted-comment-review-actions.tsx'
            )
            .useMobileTasksHostedCommentReviewActions(model),
        observedFields: ['itemCommentDraft', 'itemReviewersDraft'],
        fixture: {
          copiedLinkResetTimerRef: { current: null },
          detailPayload: payload,
          itemCommentDraft: 'a comment',
          itemReviewersDraft: 'octocat',
          mutatingStatus: false,
          actionItem: item,
          items: [item],
          copiedLinkKey: null,
          error: ''
        },
        actions: ({ actions }) => ({
          comment: () => actions().addHostedItemComment(mountFixture(item)),
          reviewers: () => actions().requestGitHubReviewers(mountFixture(item)),
          checks: () => actions().refreshGitHubChecks(mountFixture(item))
        }),
        state: (model) => ({
          payload: model.detailPayload,
          item: model.actionItem,
          error: model.error,
          mutating: model.mutatingStatus,
          draft: model.itemCommentDraft
        })
      })
  }
  function replyMerge(item: Record<string, unknown>) {
    return (context: Parameters<MountAdapter>[0]) =>
      mountModelHook(modules, context, {
        useHook: (
          model: Parameters<typeof GithubReplyMergeModule.useMobileTasksGithubReplyMergeActions>[0]
        ) =>
          modules
            .load<typeof GithubReplyMergeModule>(
              'mobile/src/tasks/item-detail/use-mobile-tasks-github-reply-merge-actions.tsx'
            )
            .useMobileTasksGithubReplyMergeActions(model),
        observedFields: ['itemReplyDrafts'],
        fixture: {
          itemReplyDrafts: { '501': 'a reply', 'comment-2': 'a reply' },
          loadTasks: async () => {},
          mutatingStatus: false,
          taskUiReady: true,
          actionItem: item,
          items: [item],
          detailPayload: item.provider === 'github' ? githubDetailPayload() : gitlabDetailPayload(),
          error: ''
        },
        actions: ({ actions }) => ({
          'review-reply': () =>
            actions().replyToGitHubComment(mountFixture(item), mountFixture(REVIEW_COMMENT)),
          'issue-reply': () =>
            actions().replyToGitHubComment(mountFixture(item), mountFixture(ISSUE_COMMENT)),
          merge: () => actions().mergeHostedReview(mountFixture(item), 'squash', 'head-sha'),
          'linear-status': () =>
            actions().setLinearStatus(
              mountFixture(LINEAR_ITEM),
              mountFixture({
                id: 'state-2',
                name: 'Done',
                type: 'completed',
                color: '#00ff00'
              })
            )
        }),
        state: (model) => ({
          payload: model.detailPayload,
          item: model.actionItem,
          items: model.items,
          error: model.error,
          mutating: model.mutatingStatus
        })
      })
  }
  return {
    'tasks.item-comment-github': commentReview(GITHUB_ISSUE_ITEM, githubDetailPayload()),
    'tasks.item-review-github': commentReview(GITHUB_PR_ITEM, githubDetailPayload()),
    'tasks.item-comment-gitlab': commentReview(GITLAB_ISSUE_ITEM, gitlabDetailPayload()),
    'tasks.item-comment-gitlab-mr': commentReview(GITLAB_MR_ITEM, gitlabDetailPayload()),
    'tasks.item-reply-merge-github': replyMerge(GITHUB_PR_ITEM),
    'tasks.item-merge-gitlab': replyMerge(GITLAB_MR_ITEM)
  }
}
