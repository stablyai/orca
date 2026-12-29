import type * as UseMobileTasksProjectFileMergeActionsModule from '../../../../tasks/project-board/use-mobile-tasks-project-file-merge-actions'
import type * as UseMobileTasksGitlabGithubStatusActionsModule from '../../../../tasks/item-detail/use-mobile-tasks-gitlab-github-status-actions'
import {
  useTaskActionMountOwners,
  type TaskActionObservedField
} from '../../react-mounting/task-action-mount-owners'
import { hookMount, performHookAction } from '../../react-mounting/hook-mount'
import { observableModel, projectObservable } from '../../react-mounting/observable-model'
import { stubOpenProjectRow } from '../../react-mounting/open-project-row-model'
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

const PROJECT_HOST = 'github.enterprise.test'

const PROJECT_REPO = { id: REPO_ID, displayName: 'Repo', path: '/repo' }

const ISSUE_ROW = {
  id: 'item-1',
  itemType: 'ISSUE',
  content: {
    repository: 'owner/repo',
    number: 1,
    url: 'https://github.enterprise.test/owner/repo/issues/1',
    title: 'Project issue',
    body: 'Project issue body',
    state: 'OPEN',
    labels: [],
    assignees: [],
    issueType: null
  },
  fieldValuesByFieldId: {}
} as const

const PR_ROW = {
  id: 'item-2',
  itemType: 'PULL_REQUEST',
  content: {
    repository: 'owner/repo',
    number: 2,
    url: 'https://github.enterprise.test/owner/repo/pull/2',
    title: 'Project pull request',
    body: 'Project pull request body',
    state: 'OPEN',
    labels: [],
    assignees: [],
    issueType: null
  },
  fieldValuesByFieldId: {}
} as const

const STATUS_FIELD = {
  id: 'field-1',
  name: 'Status',
  dataType: 'SINGLE_SELECT',
  options: []
}

const PROJECT_TABLE = {
  project: { id: 'project-1', title: 'Board', number: 3 },
  selectedView: { id: 'view-1', number: 1, name: 'Table', filter: '', layout: 'TABLE_LAYOUT' },
  fields: [STATUS_FIELD],
  rows: [ISSUE_ROW, PR_ROW]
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
  stubOpenProjectRow(model)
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

export function taskProjectRowMergeMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  const boardFixture = {
    activeGitHubProjectHost: PROJECT_HOST,
    findProjectRowRepo: () => PROJECT_REPO,
    projectMutating: false,
    projectRowDetail: githubDetailPayload(),
    projectRowItem: ISSUE_ROW,
    githubProjectTable: PROJECT_TABLE,
    projectRowDetailError: '',
    projectRowDetailRefreshSeq: 0
  }
  const rowFilesMerge: MountAdapter = (context) => {
    const useActions = modules.load<typeof UseMobileTasksProjectFileMergeActionsModule>(
      'mobile/src/tasks/project-board/use-mobile-tasks-project-file-merge-actions.tsx'
    ).useMobileTasksProjectFileMergeActions
    const useStatusActions = modules.load<typeof UseMobileTasksGitlabGithubStatusActionsModule>(
      'mobile/src/tasks/item-detail/use-mobile-tasks-gitlab-github-status-actions.tsx'
    ).useMobileTasksGitlabGithubStatusActions
    return mountModelHook(modules, context, {
      useHook: (
        model: Parameters<typeof useActions>[0] & Parameters<typeof useStatusActions>[0]
      ) => ({
        ...useActions(model),
        toggleGitHubStatus: useStatusActions(model).toggleGitHubStatus
      }),
      observedFields: [
        'expandedPrFilePath',
        'prFileContents',
        'prFileLoadingPath',
        'prFileCommentDrafts'
      ],
      fixture: {
        ...boardFixture,
        projectRowItem: PR_ROW,
        expandedPrFilePath: null,
        loadTasks: async () => {},
        mutatingStatus: false,
        prFileCommentDrafts: { 'src/index.ts:12': 'a review comment' },
        prFileContents: {},
        prFileLoadingPath: null,
        actionItem: null,
        error: ''
      },
      actions: ({ actions }) => ({
        expand: () =>
          actions().toggleProjectGitHubFileExpansion(
            mountFixture(PR_ROW),
            mountFixture({
              path: 'src/index.ts',
              status: 'modified'
            })
          ),
        'file-comment': () =>
          actions().addProjectGitHubFileReviewComment(
            mountFixture(PR_ROW),
            mountFixture({ path: 'src/index.ts', status: 'modified' }),
            12
          ),
        merge: () =>
          actions().mergeProjectGitHubPullRequest(
            mountFixture(PR_ROW),
            mountFixture('squash'),
            'head-sha'
          ),
        // Drive item open/close too; the same hook selects its method by item type.
        'issue-state': () => actions().toggleGitHubStatus(mountFixture(GITHUB_ISSUE_ITEM)),
        'pr-state': () => actions().toggleGitHubStatus(mountFixture(GITHUB_PR_ITEM))
      }),
      state: (model) => ({
        row: model.projectRowItem,
        contents: model.prFileContents,
        error: model.projectRowDetailError,
        mutating: model.projectMutating
      })
    })
  }
  return {
    'tasks.project-row-files-merge': rowFilesMerge
  }
}
