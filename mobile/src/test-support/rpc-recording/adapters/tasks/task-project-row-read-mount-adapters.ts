import type * as UseMobileTasksProjectDetailLoadingModule from '../../../../tasks/project-board/use-mobile-tasks-project-detail-loading'
import type * as UseMobileTasksProjectMetadataLoadingModule from '../../../../tasks/project-board/use-mobile-tasks-project-metadata-loading'
import type * as ProjectRowEditorStateModule from '../../../../tasks/project-board/use-project-row-editor-state'
import {
  useCommittedOwnerProjection,
  useTaskFileMountOwner
} from '../../react-mounting/task-action-mount-owners'
import { hookMount, performHookAction } from '../../react-mounting/hook-mount'
import { observableModel, projectObservable } from '../../react-mounting/observable-model'
import type {
  MountAdapter,
  MountContext,
  MountedOperation
} from '../../scenarios/recording-scenario'
import type { operationModuleLoader } from '../../module-mounting/operation-module-loader'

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
  readonly fileOwner?: boolean
  readonly fixture: Record<string, unknown>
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
    if (spec.fileOwner) {
      useTaskFileMountOwner(modules, context, model)
    }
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

// As with board loads, accepted row replies still carry an inner {ok, error} envelope.
export function taskProjectRowReadMountAdapters(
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
  const rowDetail: MountAdapter = (context) => {
    const useLoading = modules.load<typeof UseMobileTasksProjectDetailLoadingModule>(
      'mobile/src/tasks/project-board/use-mobile-tasks-project-detail-loading.tsx'
    ).useMobileTasksProjectDetailLoading
    const { useProjectRowEditorState } = modules.load<typeof ProjectRowEditorStateModule>(
      'mobile/src/tasks/project-board/use-project-row-editor-state.ts'
    )
    return mountModelHook(modules, context, {
      useHook: (
        model: Parameters<typeof useLoading>[0] &
          Parameters<typeof useLoading>[1] &
          Parameters<typeof useLoading>[2]
      ) => {
        const editors = useProjectRowEditorState(null)
        useCommittedOwnerProjection(context, {
          projectTitleDraft: editors.projectTitleDraft,
          projectBodyDraft: editors.projectBodyDraft,
          projectEditingCommentId: editors.projectEditingCommentId,
          projectEditingCommentDraft: editors.projectEditingCommentDraft,
          projectReviewersDraft: editors.projectReviewersDraft,
          projectFieldDrafts: editors.projectFieldDrafts
        })
        return useLoading(model, model, model, editors.resetProjectRowDrafts)
      },
      fileOwner: true,
      fixture: {
        ...boardFixture,
        projectRowDetail: null,
        tasksSupported: true,
        projectRowDetailLoading: false,
        expandedPrFilePath: null,
        prFileCommentDrafts: {},
        prFileContents: {},
        prFileLoadingPath: null
      },
      actions: ({ model, update }) => ({
        'replace-client': ({ client }) => {
          model.client = client
          return update()
        },
        select: ({ row }) => {
          model.projectRowItem = row === undefined ? ISSUE_ROW : row
          return update()
        },
        refresh: () => {
          model.projectRowDetailRefreshSeq = Number(model.projectRowDetailRefreshSeq) + 1
          return update()
        }
      }),
      state: (model) => ({
        detail: model.projectRowDetail,
        loading: model.projectRowDetailLoading,
        error: model.projectRowDetailError
      })
    })
  }
  const rowMetadataLoad: MountAdapter = (context) => {
    const useLoading = modules.load<typeof UseMobileTasksProjectMetadataLoadingModule>(
      'mobile/src/tasks/project-board/use-mobile-tasks-project-metadata-loading.tsx'
    ).useMobileTasksProjectMetadataLoading
    return mountModelHook(modules, context, {
      useHook: (model) => useLoading(model),
      fixture: {
        activeGitHubProjectHost: PROJECT_HOST,
        projectIssueTypeRepository: 'owner/repo',
        projectMetadataRepository: 'owner/repo',
        projectMetadataSeedLogins: 'octocat',
        tasksSupported: true,
        projectAvailableLabels: [],
        projectLabelsLoading: false,
        projectLabelsError: '',
        projectAssignableUsers: [],
        projectAssignableUsersLoading: false,
        projectAssignableUsersError: '',
        projectIssueTypes: [],
        projectIssueTypesLoading: false,
        projectIssueTypesError: ''
      },
      actions: () => ({}),
      state: (model) => ({
        labels: model.projectAvailableLabels,
        labelsError: model.projectLabelsError,
        users: model.projectAssignableUsers,
        usersError: model.projectAssignableUsersError,
        types: model.projectIssueTypes,
        typesError: model.projectIssueTypesError
      })
    })
  }
  return {
    'tasks.project-row-detail': rowDetail,
    'tasks.project-row-metadata-load': rowMetadataLoad
  }
}
