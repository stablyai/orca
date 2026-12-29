import type * as UseMobileTasksItemDetailMetadataEffectsModule from '../../../../tasks/item-detail/use-mobile-tasks-item-detail-metadata-effects'
import type * as UseMobileTasksListAndDetailEffectsModule from '../../../../tasks/task-list/use-mobile-tasks-list-and-detail-effects'
import type * as UseMobileTasksListLoadEffectsModule from '../../../../tasks/task-list/use-mobile-tasks-list-load-effects'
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

const HOSTED_REPO = { id: REPO_ID, displayName: 'Repo', path: '/repo', provider: 'github' }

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

// Drive picker stale-response guards through their published state.
export function taskItemMetadataMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  const itemMetadata: MountAdapter = (context) => {
    const useEffects = modules.load<typeof UseMobileTasksItemDetailMetadataEffectsModule>(
      'mobile/src/tasks/item-detail/use-mobile-tasks-item-detail-metadata-effects.tsx'
    ).useMobileTasksItemDetailMetadataEffects
    return mountModelHook(modules, context, {
      useHook: (model) => useEffects(model),
      observedFields: [
        'itemBodyDraft',
        'itemAvailableLabels',
        'itemLabelsLoading',
        'itemLabelsError',
        'itemAssignableUsers',
        'itemAssignableUsersLoading',
        'itemAssignableUsersError'
      ],
      fixture: {
        actionItem: GITHUB_ISSUE_ITEM,
        detailPayload: githubDetailPayload(),
        tasksSupported: true,
        itemAvailableLabels: [],
        itemAvailableLabelsError: '',
        itemLabelsLoading: false,
        itemLabelsError: '',
        itemAssignableUsers: [],
        itemAssignableUsersLoading: false,
        itemAssignableUsersError: '',
        itemBodyDraft: ''
      },
      actions: () => ({}),
      state: (model) => ({
        labels: model.itemAvailableLabels,
        labelsError: model.itemLabelsError,
        labelsLoading: model.itemLabelsLoading,
        users: model.itemAssignableUsers,
        usersError: model.itemAssignableUsersError,
        usersLoading: model.itemAssignableUsersLoading
      })
    })
  }
  const linearTeamContext: MountAdapter = (context) => {
    const useEffects = modules.load<typeof UseMobileTasksListAndDetailEffectsModule>(
      'mobile/src/tasks/task-list/use-mobile-tasks-list-and-detail-effects.tsx'
    ).useMobileTasksListAndDetailEffects
    const useListLoadEffects = modules.load<typeof UseMobileTasksListLoadEffectsModule>(
      'mobile/src/tasks/task-list/use-mobile-tasks-list-load-effects.tsx'
    ).useMobileTasksListLoadEffects
    return mountModelHook(modules, context, {
      useHook: (
        model: Parameters<typeof useEffects>[0] & Parameters<typeof useListLoadEffects>[0]
      ) => {
        useListLoadEffects(model)
        return useEffects(model)
      },
      fixture: {
        actionItem: null,
        appliedQuery: '',
        connState: 'connected',
        copiedLinkResetTimerRef: { current: null },
        githubKind: 'issues',
        githubMode: 'items',
        githubPreset: 'issues',
        hostedRepos: [HOSTED_REPO],
        jiraFilter: 'assigned',
        linearConnected: true,
        linearFilter: 'all',
        linearMetadataItem: null,
        loadLinearContext: async () => {},
        loadTasks: async () => {},
        persistTaskResumeState: () => {},
        provider: 'linear',
        refreshJiraConnection: async () => {},
        query: '',
        refreshTasks: () => {},
        repoListEnsureLoaded: async () => [HOSTED_REPO],
        showCreateTask: false,
        taskStateHydrated: true,
        taskUiReady: true,
        tasksSupported: true,
        linearTeams: [],
        linearStates: [],
        linearStatesLoading: false,
        createTeamId: null
      },
      actions: ({ model, update }) => ({
        'open-composer': () => {
          model.showCreateTask = true
          return update()
        },
        'select-metadata-item': () => {
          model.linearMetadataItem = LINEAR_ITEM
          return update()
        }
      }),
      state: (model) => ({
        teams: model.linearTeams,
        createTeamId: model.createTeamId,
        states: model.linearStates,
        statesLoading: model.linearStatesLoading
      })
    })
  }
  return {
    'tasks.item-detail-metadata': itemMetadata,
    'tasks.linear-team-context': linearTeamContext
  }
}
