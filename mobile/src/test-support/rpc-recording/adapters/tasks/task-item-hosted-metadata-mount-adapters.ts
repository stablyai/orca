import type * as UseMobileTasksLinearItemActionsModule from '../../../../tasks/providers/linear/use-mobile-tasks-linear-item-actions'
import type * as WorkspaceAndProjectStateModule from '../../../../tasks/project-board/use-mobile-tasks-workspace-and-project-state'
import type * as HostedMetadataModule from '../../../../tasks/item-detail/use-mobile-tasks-hosted-metadata-actions'
import { useLayoutEffect, useRef } from 'react'
import {
  useCommittedOwnerProjection,
  useTaskActionMountOwners,
  type TaskActionObservedField
} from '../../react-mounting/task-action-mount-owners'
import { hookMount, performHookAction } from '../../react-mounting/hook-mount'
import { observableModel, projectObservable } from '../../react-mounting/observable-model'
import type * as Recording from '../../scenarios/recording-scenario'
import type { operationModuleLoader } from '../../module-mounting/operation-module-loader'
import { mountFixture } from '../../react-mounting/recorder-fixture-shape'

const REPO_ID = 'repo-1'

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

function linearDetailPayload(): Record<string, unknown> {
  return {
    provider: 'linear',
    description: 'description',
    comments: [],
    labels: [],
    assignee: undefined,
    project: null,
    children: []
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
  context: Recording.MountContext,
  spec: ModelHookSpec<Actions>
): Recording.MountedOperation {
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

export function taskItemHostedMetadataMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, Recording.MountAdapter> {
  function hostedMetadata(item: Record<string, unknown>) {
    return (context: Parameters<Recording.MountAdapter>[0]) =>
      mountModelHook(modules, context, {
        useHook: (
          model: Parameters<typeof HostedMetadataModule.useMobileTasksHostedMetadataActions>[0]
        ) =>
          modules
            .load<typeof HostedMetadataModule>(
              'mobile/src/tasks/item-detail/use-mobile-tasks-hosted-metadata-actions.tsx'
            )
            .useMobileTasksHostedMetadataActions(model),
        observedFields: [
          'itemAddLabelsDraft',
          'itemRemoveLabelsDraft',
          'itemAddAssigneesDraft',
          'itemRemoveAssigneesDraft'
        ],
        fixture: {
          detailPayload: item.provider === 'github' ? githubDetailPayload() : gitlabDetailPayload(),
          loadTasks: async () => {},
          mutatingStatus: false,
          actionItem: item,
          items: [item],
          error: ''
        },
        actions: ({ actions }) => ({
          'update-pr': () =>
            actions().updateGitHubPullRequestMetadata(mountFixture(GITHUB_PR_ITEM), {
              title: 'Renamed',
              body: 'new body'
            }),
          'update-gitlab': () =>
            actions().updateGitLabIssueMetadata(mountFixture(item), {
              title: 'Renamed',
              addLabels: ['triage']
            })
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
  const linearItem: Recording.MountAdapter = (context) => {
    const useActions = modules.load<typeof UseMobileTasksLinearItemActionsModule>(
      'mobile/src/tasks/providers/linear/use-mobile-tasks-linear-item-actions.tsx'
    ).useMobileTasksLinearItemActions
    const useWorkspace = modules.load<typeof WorkspaceAndProjectStateModule>(
      'mobile/src/tasks/project-board/use-mobile-tasks-workspace-and-project-state.tsx'
    ).useMobileTasksWorkspaceAndProjectState
    return mountModelHook(modules, context, {
      useHook: (
        model: Parameters<typeof useActions>[0] &
          Pick<Parameters<typeof useWorkspace>[0], 'actionItem'>
      ) => {
        const initialDraft = useRef(model.linearCommentDraft)
        const { linearCommentDraft, setLinearCommentDraft } = useWorkspace(
          mountFixture<Parameters<typeof useWorkspace>[0]>({
            actionItem: model.actionItem,
            setActionItem: model.setActionItem
          })
        )
        // The comment box is kept per item, so its fixture text goes in once the item is selected.
        const seeded = useRef(false)
        useLayoutEffect(() => {
          if (!seeded.current && model.actionItem) {
            seeded.current = true
            setLinearCommentDraft(initialDraft.current)
          }
        })
        useCommittedOwnerProjection(context, { linearCommentDraft })
        return useActions(Object.assign(model, { linearCommentDraft, setLinearCommentDraft }))
      },
      fixture: {
        linearCommentDraft: 'a linear comment',
        linearSubIssueTitle: 'A sub-issue',
        mutatingStatus: false,
        actionItem: LINEAR_ITEM,
        detailPayload: linearDetailPayload(),
        error: ''
      },
      actions: ({ actions }) => ({
        'edit-comment': ({ body }) => {
          if (typeof body !== 'string') {
            throw new Error('A Linear comment edit requires text')
          }
          actions().setLinearCommentDraft(body)
        },
        comment: () => actions().addLinearComment(mountFixture(LINEAR_ITEM)),
        'sub-issue-open': () =>
          actions().openLinearSubIssue(
            mountFixture({ id: 'issue-2', identifier: 'ENG-2' }),
            mountFixture(LINEAR_ITEM)
          ),
        'sub-issue-create': () => actions().createLinearSubIssue(mountFixture(LINEAR_ITEM))
      }),
      state: (model) => ({
        payload: model.detailPayload,
        item: model.actionItem,
        error: model.error,
        mutating: model.mutatingStatus
      })
    })
  }
  return {
    'tasks.item-metadata-github': hostedMetadata(GITHUB_PR_ITEM),
    'tasks.item-metadata-gitlab': hostedMetadata(GITLAB_ISSUE_ITEM),
    'tasks.item-metadata-gitlab-mr': hostedMetadata(GITLAB_MR_ITEM),
    'tasks.linear-item-actions': linearItem
  }
}
