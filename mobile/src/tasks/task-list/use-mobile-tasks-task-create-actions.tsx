import { translate } from '../../i18n/mobile-i18n'
import { triggerError } from '../../platform/haptics/haptics'
import { describeLoadError } from '../../components/feedback/load-error-description'
import { ISSUE_CREATE_REPLAY_RUNTIME_CAPABILITY } from '../../../../src/shared/work-items/task-source-runtime-capabilities'
import { randomV4Uuid } from '../../platform/random-v4-uuid'
import {
  isWriteUnconfirmed,
  sendReplayableWrite,
  type ReplayableWriteFields
} from '../../transport/rpc/replayable-write'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { LinearItemActionsModel } from '../providers/linear/use-mobile-tasks-linear-item-actions'
import { useCallback, useRef, useState } from 'react'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import {
  createGitHubTask,
  createGitLabTask,
  createLinearTask
} from '../item-detail/mobile-tasks-item-mapping'
import {
  githubIssueCreate,
  gitlabIssueCreate,
  linearIssueCreate
} from '../item-detail/mobile-task-item-state-operations'
import { readGitHubListsFresh } from './github-work-item-client-slots'
import { taskRepoPreferenceWrite } from './mobile-task-list-operations'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

export function useMobileTasksTaskCreateActions(model: LinearItemActionsModel) {
  const colors = useMobileColors()
  const {
    client,
    clientRef,
    createBody,
    createRepoId,
    createTeamId,
    createTitle,
    creatingTask,
    hostedRepos,
    invalidateTaskStreams,
    linearTeams,
    loadTasks,
    createSource,
    repoListReload,
    setActionItem,
    setCreateBody,
    setCreateTitle,
    setCreatingTask,
    setError,
    setShowCreateTask,
    taskStateHydrated,
    taskUiReady,
    tasksSupported
  } = model
  // Not the list's `error`: a reload clears that one, and the sheet covers it.
  const [createNotice, setCreateNotice] = useState('')
  // Creating the same issue again after a lost reply reuses its id, so the host answers with the first one.
  const unconfirmedCreateRef = useRef<{ request: string; mutationId: string } | null>(null)
  const createTask = useCallback(async (): Promise<void> => {
    if (!client || !tasksSupported || !taskStateHydrated || creatingTask) {
      return
    }
    const title = createTitle.trim()
    if (!title) {
      return
    }
    const refreshList = async (): Promise<void> => {
      const sameHost = !clientRef || clientRef.current === client
      invalidateTaskStreams?.({ provider: createSource, activeConnection: sameHost })
      if (sameHost && client.getState() === 'connected') {
        await loadTasks({ silent: true, joinStreams: true })
      }
    }
    const sendCreate = async <Params extends object>(
      params: Params,
      send: (params: Params & ReplayableWriteFields) => Promise<RpcResponse>
    ): Promise<RpcResponse> => {
      const request = JSON.stringify([createSource, params])
      const mutationId =
        unconfirmedCreateRef.current?.request === request
          ? unconfirmedCreateRef.current.mutationId
          : randomV4Uuid()
      unconfirmedCreateRef.current = { request, mutationId }
      const write = { mutationId, params, capability: ISSUE_CREATE_REPLAY_RUNTIME_CAPABILITY }
      const response = await sendReplayableWrite(client, write, (fields) =>
        send({ ...params, ...fields })
      )
      unconfirmedCreateRef.current = null
      return response
    }
    setCreatingTask(true)
    setCreateNotice('')
    try {
      if (createSource === 'github' || createSource === 'gitlab') {
        const repo = hostedRepos.find((entry) => entry.id === createRepoId) ?? hostedRepos[0]
        if (!repo) {
          throw new Error(
            `Add a Git repository before creating a ${createSource === 'github' ? 'GitHub' : 'GitLab'} issue.`
          )
        }
        const operation = createSource === 'github' ? githubIssueCreate : gitlabIssueCreate
        const created = operation.interpret(
          await sendCreate({ repo: `id:${repo.id}`, title, body: createBody }, (params) =>
            operation.request(client, params)
          )
        )
        if (created.ok === false) {
          throw new Error(
            created.error ??
              translate(
                'tasks.listErrors.createProviderIssueFailed',
                'Failed to create {{provider}} issue',
                { provider: createSource === 'github' ? 'GitHub' : 'GitLab' }
              )
          )
        }
        if (typeof created.number === 'number') {
          const createdAt = new Date().toISOString()
          if (createSource === 'github') {
            setActionItem(
              createGitHubTask(repo, {
                id: `issue:${created.number}`,
                type: 'issue',
                number: created.number,
                title,
                state: 'open',
                url: created.url ?? '',
                labels: [],
                updatedAt: createdAt,
                author: null
              })
            )
          } else {
            setActionItem(
              createGitLabTask(repo, {
                id: `issue:${created.number}`,
                type: 'issue',
                number: created.number,
                title,
                state: 'opened',
                url: created.url ?? '',
                labels: [],
                updatedAt: createdAt,
                author: null
              })
            )
          }
        }
      } else {
        const team = linearTeams.find((entry) => entry.id === createTeamId) ?? linearTeams[0]
        if (!team) {
          throw new Error('Select a Linear team first.')
        }
        const reply = await sendCreate(
          {
            teamId: team.id,
            title,
            description: createBody.trim() || undefined,
            workspaceId: team.workspaceId
          },
          (params) => linearIssueCreate.request(client, params)
        )
        const result = linearIssueCreate.interpret(reply)
        if (result.ok === false || !result.id || !result.identifier) {
          throw new Error(
            result.error ??
              translate('tasks.listErrors.createLinearIssueFailed', 'Failed to create Linear issue')
          )
        }
        setActionItem(
          createLinearTask({
            id: result.id,
            workspaceId: team.workspaceId,
            workspaceName: team.workspaceName,
            identifier: result.identifier,
            title: result.title ?? title,
            description: createBody.trim(),
            url: result.url ?? '',
            state: { name: 'Open', type: 'unstarted', color: colors.accentBlue },
            team,
            labels: [],
            priority: 0,
            updatedAt: new Date().toISOString()
          }) as Extract<TaskItem, { provider: 'linear' }>
        )
      }
      setShowCreateTask(false)
      // Text typed while the create ran, here or in a reopened sheet, is not what it sent.
      setCreateTitle((current) => (current === createTitle ? '' : current))
      setCreateBody((current) => (current === createBody ? '' : current))
      await refreshList()
    } catch (err) {
      triggerError()
      if (isWriteUnconfirmed(err)) {
        setCreateNotice(
          translate(
            'tasks.listErrors.createIssueUnconfirmed',
            'Not confirmed. Check the issues before creating it again.'
          )
        )
        readGitHubListsFresh(client)
        void refreshList()
        return
      }
      const reason =
        err instanceof Error
          ? err.message
          : translate('tasks.listErrors.createTaskFailed', 'Failed to create task')
      setCreateNotice(describeLoadError(reason, translate).message)
    } finally {
      setCreatingTask(false)
    }
  }, [
    client,
    clientRef,
    createBody,
    createRepoId,
    createTeamId,
    createTitle,
    creatingTask,
    hostedRepos,
    invalidateTaskStreams,
    linearTeams,
    loadTasks,
    createSource,
    taskStateHydrated,
    tasksSupported,
    colors
  ])

  const setGitHubIssueSourcePreference = useCallback(
    async (repo: RepoSummary, preference: 'upstream' | 'origin'): Promise<void> => {
      if (!client || !taskUiReady) {
        return
      }
      const generation = client.getGeneration?.()
      setError('')
      try {
        const reply = await taskRepoPreferenceWrite.request(
          client,
          {
            repo: `id:${repo.id}`,
            updates: { issueSourcePreference: preference }
          },
          { timeoutMs: 15_000 }
        )
        taskRepoPreferenceWrite.interpret(reply)
        // The host owns issue-source preference; reread authoritative repos instead of patching cached state.
        await repoListReload().catch(() => {})
        const sameConnection =
          (!clientRef || clientRef.current === client) && client.getGeneration?.() === generation
        invalidateTaskStreams?.({ provider: 'github', activeConnection: sameConnection })
        if (sameConnection) {
          await loadTasks({ silent: true, joinStreams: true })
        }
      } catch (err) {
        triggerError()
        setError(
          err instanceof Error
            ? err.message
            : translate('tasks.listErrors.updateIssueSourceFailed', 'Failed to update issue source')
        )
      }
    },
    [client, clientRef, invalidateTaskStreams, loadTasks, repoListReload, taskUiReady]
  )
  return { ...model, createNotice, setCreateNotice, createTask, setGitHubIssueSourcePreference }
}

export type TaskCreateActionsModel = ReturnType<typeof useMobileTasksTaskCreateActions>
