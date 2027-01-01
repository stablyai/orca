import type { TaskPageGroups } from './task-page-groups'
import { appStoreActions } from '@/store/actions'
import { useLinearCommittedState } from '@/lib/work-items/linear/linear-issue-committed-state'
import { taskSourceEnvironmentId } from '@/lib/work-items/task-source-runtime-target'
import { getLinearSourceScope } from '@/store/slices/linear/linear-slice-scope'
import {
  projectLinearIssue,
  registerLinearIssueConsumer
} from '@/store/slices/linear/linear-issue-write-publication'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import {
  useState,
  useMemo,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef
} from 'react'
import type { LinearIssue } from '../../../../shared/linear/issue-types'
import type { JiraIssue } from '../../../../shared/jira/jira-types'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import {
  findTaskPageJiraIssue,
  pickNewerJiraIssue
} from '@/components/task-page/jira/listing/task-page-jira-cache-selectors'
export function useTaskPageDetailRouting(
  groups: Pick<TaskPageGroups, 'taskPage' | 'sourceHosts' | 'codeHostDetail'>
) {
  const { pageData } = groups.taskPage
  const { linearTaskSourceContext, jiraTaskSourceContext } = groups.sourceHosts
  const { setDialogWorkItem } = groups.codeHostDetail
  const { openTaskPage } = appStoreActions
  const openedContext =
    pageData.openLinearSourceContext?.provider === 'linear' && pageData.openLinearIssue
      ? pageData.openLinearSourceContext
      : null
  // On the list's own host the detail shares the list's scope, so an edit reaches the list.
  const linearDetailSourceContext =
    openedContext &&
    taskSourceEnvironmentId(openedContext) !== taskSourceEnvironmentId(linearTaskSourceContext)
      ? openedContext
      : linearTaskSourceContext
  const source = linearDetailSourceContext ?? defaultScopeSource(groups.taskPage.settings)
  // Keyed by the source it was opened with: a default host that changes and returns must not reopen it.
  const openedKey = useAppStore(() => getLinearSourceScope(openedContext ?? source).contextKey)
  const scope = getLinearSourceScope(source)
  const signedOut = useAppStoreFields(
    ['linearStatusChecked', 'linearStatus'],
    (s) => s.linearStatusChecked && !s.linearStatus.connected
  )
  const target = JSON.stringify([
    openedKey,
    // A signed-out default host closes the issue; signing in again must bring it back.
    signedOut,
    pageData.openLinearIssue?.id,
    pageData.openLinearIssue?.workspaceId
  ])
  const seed = useMemo(
    () => ({
      id: pageData.openLinearIssue?.id ?? null,
      fallback: pageData.openLinearIssue
        ? projectLinearIssue(scope, pageData.openLinearIssue)
        : null,
      canFloat: Boolean(pageData.openLinearIssue),
      request: {}
    }),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Why: the complete source/runtime/occurrence target owns this seed.
    [target]
  )
  const saved = useLinearCommittedState(target, seed, scope)
  const { publish, committed } = saved
  const linearSelection = saved.value
  const selectedLinearIssueId = linearSelection.id
  const selectedLinearIssueFallback = linearSelection.fallback
  const selectedLinearIssueCanFloat = linearSelection.canFloat
  const selectedLinearIssue = selectedLinearIssueId ? selectedLinearIssueFallback : null
  const registrationRef = useRef<ReturnType<typeof registerLinearIssueConsumer> | null>(null)
  useLayoutEffect(() => {
    const issue = linearSelection.fallback
    if (!issue) {
      return
    }
    const request = linearSelection.request
    const registration = registerLinearIssueConsumer(scope, issue.id, (publication) => {
      publish(
        (previous, fields) => {
          if (!previous.fallback) {
            return previous
          }
          const patch: Partial<LinearIssue> = {}
          for (const field of publication.fields) {
            if (fields?.includes(field)) {
              Object.assign(
                patch,
                field === 'labels'
                  ? { labels: publication.patch.labels, labelIds: publication.patch.labelIds }
                  : { [field]: publication.patch[field] }
              )
            }
          }
          return { ...previous, fallback: { ...previous.fallback, ...patch } }
        },
        (field) => field !== undefined && publication.current(field),
        {
          fields: publication.fields,
          matches: (previous) =>
            previous.request === request &&
            previous.fallback?.id === issue.id &&
            previous.fallback.workspaceId === issue.workspaceId
        }
      )
    })
    registrationRef.current = registration
    return () => {
      registration.release()
      if (registrationRef.current === registration) {
        registrationRef.current = null
      }
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Why: exact selection/source/occurrence owns the registration, saved edits do not.
  }, [
    target,
    scope.contextKey,
    linearSelection.request,
    selectedLinearIssueId,
    selectedLinearIssueFallback?.workspaceId,
    publish
  ])
  const setSelectedLinearIssue = useCallback(
    (
      issue: LinearIssue | null,
      options?: {
        allowOutsideList?: boolean
        isCurrent?: () => boolean
        expectedSelection?: object
      }
    ) => {
      const committedSelection = committed.current?.saved.value
      const expectedRequest =
        options?.expectedSelection ?? (options?.isCurrent ? committedSelection?.request : undefined)
      const next = {
        request: {},
        id: issue?.id ?? null,
        fallback: issue && !options?.isCurrent ? projectLinearIssue(scope, issue) : issue,
        canFloat: Boolean(issue && options?.allowOutsideList)
      }
      publish(() => next, options?.isCurrent, {
        matches: expectedRequest ? (previous) => previous.request === expectedRequest : undefined,
        acknowledge:
          options?.isCurrent &&
          issue?.id === committedSelection?.id &&
          issue?.workspaceId === committedSelection?.fallback?.workspaceId
            ? registrationRef.current?.capture()
            : undefined
      })
    },
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Why: publish captures the full source/runtime target; committed is the stable current reducer pointer.
    [publish, committed, scope.contextKey]
  )
  const clearSelectedLinearIssue = useCallback(
    () => setSelectedLinearIssue(null),
    [setSelectedLinearIssue]
  )
  // A host change closes the issue but keeps it in the page data, so opening it again must show it.
  const showOpenedLinearIssue = useEffectEvent(({ openLinearIssue }: typeof pageData) => {
    if (openLinearIssue && !selectedLinearIssueId) {
      setSelectedLinearIssue(openLinearIssue, { allowOutsideList: true })
    }
  })
  useEffect(() => showOpenedLinearIssue(pageData), [pageData])
  const openLinearDetailPage = useCallback(
    (issue: LinearIssue, sourceContext = linearTaskSourceContext) => {
      openTaskPage(
        {
          taskSource: 'linear',
          openLinearIssue: issue,
          openLinearSourceContext: sourceContext
        },
        {
          recordTasksInteraction: false,
          inPage: true,
          linearListContext: linearTaskSourceContext
        }
      )
    },
    [linearTaskSourceContext, openTaskPage]
  )
  const openRelatedLinearIssue = useCallback(
    (issue: LinearIssue) => {
      openLinearDetailPage(issue, linearDetailSourceContext)
    },
    [linearDetailSourceContext, openLinearDetailPage]
  )
  const [selectedJiraIssueKeyState, setSelectedJiraIssueKey] = useState<string | null>(null)
  const [selectedJiraIssueFallbackState, setSelectedJiraIssueFallback] = useState<JiraIssue | null>(
    null
  )
  const setSelectedJiraIssue = useCallback((issue: JiraIssue | null) => {
    setSelectedJiraIssueKey(issue?.key ?? null)
    setSelectedJiraIssueFallback(issue)
  }, [])
  const closeTaskDetailPage = useCallback(() => {
    setSelectedJiraIssue(null)
    const state = useAppStore.getState()
    const currentEntry = state.worktreeNavHistory[state.worktreeNavHistoryIndex]
    if (
      typeof currentEntry === 'object' &&
      currentEntry.kind === 'task-detail' &&
      state.worktreeNavHistoryIndex > 0
    ) {
      state.goBackWorktree()
      return
    }
    setDialogWorkItem(null)
    clearSelectedLinearIssue()
    useAppStore.setState((s) => ({
      taskPageData: {
        ...s.taskPageData,
        openGitHubWorkItem: undefined,
        openGitHubSourceContext: undefined,
        openGitHubInitialTab: undefined,
        openGitLabWorkItem: undefined,
        openGitLabSourceContext: undefined,
        openLinearIssue: undefined,
        openLinearSourceContext: undefined,
        openJiraIssue: undefined,
        openJiraSourceContext: undefined
      }
    }))
  }, [clearSelectedLinearIssue, setDialogWorkItem, setSelectedJiraIssue])
  const selectedJiraIssueKey = pageData.openJiraIssue?.key ?? selectedJiraIssueKeyState
  const selectedJiraIssueFallback = pageData.openJiraIssue ?? selectedJiraIssueFallbackState
  const jiraCacheSnapshot = useAppStoreFields(
    ['jiraIssueCache', 'jiraSearchCache'],
    useShallow((s) => ({
      issueCache: s.jiraIssueCache,
      searchCache: s.jiraSearchCache
    }))
  )
  const selectedJiraSiteId =
    selectedJiraIssueFallback?.siteId ?? pageData.openJiraIssue?.siteId ?? null
  const cachedSelectedJiraIssue = useMemo(
    () =>
      findTaskPageJiraIssue(
        jiraCacheSnapshot.issueCache,
        jiraCacheSnapshot.searchCache,
        selectedJiraIssueKey,
        { sourceContext: jiraTaskSourceContext, siteId: selectedJiraSiteId }
      ),
    [
      jiraCacheSnapshot.issueCache,
      jiraCacheSnapshot.searchCache,
      selectedJiraIssueKey,
      jiraTaskSourceContext,
      selectedJiraSiteId
    ]
  )
  const selectedJiraIssue = selectedJiraIssueKey
    ? cachedSelectedJiraIssue && selectedJiraIssueFallback
      ? pickNewerJiraIssue(selectedJiraIssueFallback, cachedSelectedJiraIssue)
      : (cachedSelectedJiraIssue ?? selectedJiraIssueFallback)
    : null
  const jiraDetailSourceContext = useMemo(() => {
    if (
      selectedJiraIssue &&
      pageData.openJiraSourceContext?.provider === 'jira' &&
      pageData.openJiraIssue?.key === selectedJiraIssue.key &&
      pageData.openJiraIssue.siteId === selectedJiraIssue.siteId
    ) {
      return pageData.openJiraSourceContext
    }
    return jiraTaskSourceContext
  }, [
    jiraTaskSourceContext,
    pageData.openJiraIssue,
    pageData.openJiraSourceContext,
    selectedJiraIssue
  ])
  const openJiraDetailPage = useCallback(
    (issue: JiraIssue) => {
      openTaskPage(
        {
          taskSource: 'jira',
          openJiraIssue: issue,
          openJiraSourceContext: jiraTaskSourceContext
        },
        {
          recordTasksInteraction: false,
          inPage: true
        }
      )
    },
    [jiraTaskSourceContext, openTaskPage]
  )

  return {
    jiraDetail: {
      selectedJiraIssueKey,
      setSelectedJiraIssueKey,
      setSelectedJiraIssueFallback,
      jiraCacheSnapshot,
      selectedJiraIssue,
      jiraDetailSourceContext,
      setSelectedJiraIssue,
      openJiraDetailPage
    },
    detailPage: { closeTaskDetailPage },
    linearDetail: {
      linearSelectionRequest: linearSelection.request,
      selectedLinearIssueId,
      selectedLinearIssueCanFloat,
      selectedLinearIssue,
      linearDetailSourceContext,
      setSelectedLinearIssue,
      clearSelectedLinearIssue,
      openLinearDetailPage,
      openRelatedLinearIssue
    }
  }
}
