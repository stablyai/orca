import { useEffect, useRef, useState } from 'react'
import { getEnvironmentRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { classifyTransitionRequirements } from '../../../../../../shared/jira/jira-transition-fields'
import type {
  JiraIssue,
  JiraIssueUpdate,
  JiraProjectStatusOrder,
  JiraTransition
} from '../../../../../../shared/jira/jira-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { TaskPageJiraBoard, jiraBoardIssueRefKey } from './task-page-jira-board'
import type { TaskPageJiraBoardSection } from './task-page-jira-board-sections'
import { JiraBoardMoveDialog, type JiraBoardMovePrompt } from './task-page-jira-board-move-dialog'
import { applyJiraBoardMove, getJiraBoardMoveTransitions } from './task-page-jira-board-move'
import { formatRelativeTime } from '../../task-page-source-context'
import {
  enqueueJiraIssueMutation,
  jiraIssueRequestScope
} from '../issue-workspace/jira-issue-mutation-queue'
import { appStoreActions } from '@/store/actions'

type Props = {
  issues: JiraIssue[]
  statusOrder: JiraProjectStatusOrder | null
  selectedIssue: JiraIssue | null
  sourceContext: TaskSourceContext | null
  target: RuntimeClientTarget | null
  scopeKey: string
  /** Scopes the saved lane order; the status order's own scope, so each board keeps its own. */
  columnOrderScopeKey: string
  showSiteContext: boolean
  loading?: boolean
  onOpenIssue: (issue: JiraIssue) => void
  onStartWorkspace: (issue: JiraIssue) => void
  onRefresh: () => void
}

export function TaskPageJiraBoardView({
  issues,
  statusOrder,
  selectedIssue,
  sourceContext,
  target,
  scopeKey,
  columnOrderScopeKey,
  showSiteContext,
  loading = false,
  onOpenIssue,
  onStartWorkspace,
  onRefresh
}: Props): React.JSX.Element {
  const t = useTranslate()
  const patchJiraIssue = appStoreActions.patchJiraIssue
  const [prompt, setPrompt] = useState<JiraBoardMovePrompt | null>(null)
  const [pending, setPending] = useState(false)
  const lockedIssueRef = useRef<string | null>(null)
  const lastDestinationRef = useRef<TaskPageJiraBoardSection | null>(null)
  const requestRef = useRef(0)
  useEffect(
    () => () => {
      requestRef.current += 1
    },
    []
  )

  const targetKey = target ? runtimeTargetEnvironmentId(target) : null
  // A move started on one host must not be submitted against another.
  useEffect(() => {
    requestRef.current += 1
    lockedIssueRef.current = null
    setPrompt(null)
    setPending(false)
  }, [scopeKey, targetKey])

  function close(): void {
    if (pending) {
      return
    }
    requestRef.current += 1
    lockedIssueRef.current = null
    setPrompt(null)
  }

  async function apply(
    issue: JiraIssue,
    transition: JiraTransition,
    updates: JiraIssueUpdate
  ): Promise<void> {
    if (!target) {
      return
    }
    const request = requestRef.current
    const patchOptions = {
      sourceContext,
      siteId: issue.siteId,
      ...(!sourceContext
        ? { contextKey: getEnvironmentRuntimeContextKey(runtimeTargetEnvironmentId(target)) }
        : {})
    }
    setPending(true)
    try {
      const mutationScope = jiraIssueRequestScope(issue, sourceContext, {
        activeRuntimeEnvironmentId: runtimeTargetEnvironmentId(target)
      })
      if (!mutationScope) {
        return
      }
      let latest: JiraIssue | null = null
      await enqueueJiraIssueMutation({
        scope: mutationScope,
        previous: issue,
        optimistic: { status: transition.to },
        commentsChanged: Boolean(updates.transitionComment?.trim()),
        update: async () => {
          const saved = await applyJiraBoardMove(target, issue, updates)
          latest = saved.latest
          return saved.result
        },
        refresh: async () => latest,
        patchIssue: (patch) => patchJiraIssue(issue.key, patch, patchOptions)
      })
      if (requestRef.current !== request) {
        return
      }
      lockedIssueRef.current = null
      setPrompt(null)
      onRefresh()
    } catch (error) {
      if (requestRef.current !== request) {
        return
      }
      setPrompt((current) =>
        current
          ? {
              ...current,
              selected: transition,
              error:
                error instanceof Error
                  ? error.message
                  : t(
                      'auto.components.taskPageJiraBoard.changeStatusFailed',
                      'Failed to change status.'
                    )
            }
          : null
      )
    } finally {
      if (requestRef.current === request) {
        setPending(false)
      }
    }
  }

  async function choose(issue: JiraIssue, transition: JiraTransition): Promise<void> {
    setPrompt((current) => (current ? { ...current, selected: transition, error: null } : null))
    if (classifyTransitionRequirements(transition).kind === 'none') {
      await apply(issue, transition, { transitionId: transition.id })
    }
  }

  async function move(
    issue: JiraIssue,
    destination: TaskPageJiraBoardSection,
    force = false
  ): Promise<void> {
    if (loading || !target || lockedIssueRef.current) {
      return
    }
    const request = ++requestRef.current
    lockedIssueRef.current = jiraBoardIssueRefKey(issue)
    lastDestinationRef.current = destination
    setPrompt({
      issue,
      destination: destination.label,
      selected: null,
      transitions: [],
      error: null,
      loading: true
    })
    try {
      const transitions = await getJiraBoardMoveTransitions(
        target,
        scopeKey,
        issue,
        destination,
        force
      )
      if (requestRef.current !== request) {
        return
      }
      if (!transitions.length) {
        throw new Error(
          t('jira.board.noTransition', 'No status change to {{column}} is available for {{key}}.', {
            column: destination.label,
            key: issue.key
          })
        )
      }
      setPrompt({
        issue,
        destination: destination.label,
        selected: null,
        transitions,
        error: null,
        loading: false
      })
      if (transitions.length === 1) {
        await choose(issue, transitions[0])
      }
    } catch (error) {
      if (requestRef.current !== request) {
        return
      }
      setPrompt({
        issue,
        destination: destination.label,
        selected: null,
        transitions: [],
        loading: false,
        error:
          readIpcErrorDetail(error) ??
          t('auto.components.jiraIssue.loadStatusChangesFailed', 'Failed to load status changes.')
      })
    }
  }

  return (
    <>
      <TaskPageJiraBoard
        columnOrderScopeKey={columnOrderScopeKey}
        issues={issues}
        statusOrder={statusOrder}
        selectedIssue={selectedIssue}
        showSiteContext={showSiteContext}
        onOpenIssue={onOpenIssue}
        onStartWorkspace={onStartWorkspace}
        formatUpdatedAt={formatRelativeTime}
        updatingIssueKeys={
          new Set(
            loading || !target
              ? issues.map(jiraBoardIssueRefKey)
              : prompt
                ? [jiraBoardIssueRefKey(prompt.issue)]
                : []
          )
        }
        onMoveIssue={move}
      />
      <JiraBoardMoveDialog
        prompt={prompt}
        pending={pending}
        onClose={close}
        onBack={() =>
          setPrompt((current) => (current ? { ...current, selected: null, error: null } : null))
        }
        onChoose={(transition) => {
          if (prompt) {
            void choose(prompt.issue, transition)
          }
        }}
        onSubmit={async (updates) => {
          if (prompt?.selected) {
            await apply(prompt.issue, prompt.selected, updates)
          }
        }}
        onRetry={() => {
          if (!prompt || !lastDestinationRef.current) {
            return
          }
          const issue = prompt.issue
          const destination = lastDestinationRef.current
          lockedIssueRef.current = null
          void move(issue, destination, true)
        }}
      />
    </>
  )
}
