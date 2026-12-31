import { useEffect, useRef, useState } from 'react'
import { getEnvironmentRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { classifyTransitionRequirements } from '#shared/jira/jira-transition-fields'
import type {
  JiraIssue,
  JiraIssueUpdate,
  JiraProjectStatusOrder,
  JiraTransition
} from '#shared/jira/jira-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { TaskPageJiraBoard, jiraBoardIssueRefKey } from './task-page-jira-board'
import type { TaskPageJiraBoardSection } from './task-page-jira-board-sections'
import { JiraBoardMoveDialog, type JiraBoardMovePrompt } from './task-page-jira-board-move-dialog'
import { applyJiraBoardMove, getJiraBoardMoveTransitions } from './task-page-jira-board-move'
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
  const lastMoveRef = useRef<{
    destination: TaskPageJiraBoardSection
    attemptedTransition: JiraTransition | null
  } | null>(null)
  const requestRef = useRef(0)
  useEffect(
    () => () => {
      requestRef.current += 1
    },
    []
  )

  function close(): void {
    if (pending) {
      return
    }
    requestRef.current += 1
    lockedIssueRef.current = null
    setPrompt(null)
  }

  function issueScope(issue: JiraIssue): string | null {
    return target
      ? jiraIssueRequestScope(issue, sourceContext, {
          activeRuntimeEnvironmentId: runtimeTargetEnvironmentId(target)
        })
      : null
  }

  async function apply(
    issue: JiraIssue,
    transition: JiraTransition,
    updates: JiraIssueUpdate
  ): Promise<boolean> {
    if (!target) {
      return false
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
      const mutationScope = issueScope(issue)
      if (!mutationScope) {
        return false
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
        return true
      }
      lockedIssueRef.current = null
      setPrompt(null)
      onRefresh()
      return true
    } catch (error) {
      if (requestRef.current !== request) {
        return false
      }
      setPrompt((current) =>
        current
          ? {
              ...current,
              selected: transition,
              error:
                readIpcErrorDetail(error) ??
                t(
                  'auto.components.taskPageJiraBoard.changeStatusFailed',
                  'Failed to change status.'
                )
            }
          : null
      )
      return false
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
    retry?: { attemptedTransition: JiraTransition | null }
  ): Promise<void> {
    if (loading || !target || (!retry && lockedIssueRef.current)) {
      return
    }
    const request = ++requestRef.current
    lockedIssueRef.current = jiraBoardIssueRefKey(issue)
    const attemptedTransition = retry?.attemptedTransition ?? null
    lastMoveRef.current = { destination, attemptedTransition }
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
        Boolean(retry)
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
      // A retry repeats only the attempted transition; any replacement is the user's choice.
      const transition = attemptedTransition
        ? transitions.find(
            ({ id, name, to }) =>
              id === attemptedTransition.id &&
              name === attemptedTransition.name &&
              to.id === attemptedTransition.to.id
          )
        : transitions.length === 1
          ? transitions[0]
          : null
      if (transition) {
        await choose(issue, transition)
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
        issueScope={prompt && issueScope(prompt.issue)}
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
        onSubmit={async (updates) =>
          prompt?.selected ? apply(prompt.issue, prompt.selected, updates) : false
        }
        onRetry={() => {
          const lastMove = lastMoveRef.current
          if (!prompt || !lastMove || prompt.loading || pending) {
            return
          }
          void move(prompt.issue, lastMove.destination, {
            attemptedTransition: prompt.selected ?? lastMove.attemptedTransition
          })
        }}
      />
    </>
  )
}
