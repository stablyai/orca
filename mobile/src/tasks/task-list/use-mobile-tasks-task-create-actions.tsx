import { translate } from '../../i18n/mobile-i18n'
import { triggerError } from '../../platform/haptics/haptics'
import { describeLoadError } from '../../components/feedback/load-error-description'
import {
  isWriteUnconfirmed,
  readRememberedWrite,
  rememberedWriteHost,
  sendRememberedWrite
} from '../../transport/rpc/remembered-write'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import {
  flushDurableDraftFields,
  loadDurableDraftFields,
  readDurableDraftFields,
  updateDurableDraftField
} from '../../drafts/durable-draft-fields'
import { draftTextHash, durableDraftRowKey } from '../../drafts/durable-draft-rows'
import type { LinearItemActionsModel } from '../providers/linear/use-mobile-tasks-linear-item-actions'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { LinearTeam, RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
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

/** Creates an issue once: sent again with the same words, also after the app was closed, it first asks
 *  the computer what became of the last one. */
async function sendTaskCreate(
  client: RpcClient,
  hostId: string,
  { method, repo, words }: { method: string; repo?: string; words: readonly unknown[] },
  send: (host: RpcClient, clientWriteId: string) => Promise<RpcResponse>
): Promise<RpcResponse> {
  // One field per text sent: another create must not replace or clear this one's write id.
  const sentKey = durableDraftRowKey(hostId, 'taskCreateSent', '', '')
  const content = draftTextHash(JSON.stringify([method, repo, ...words]))
  await loadDurableDraftFields(sentKey, undefined, 'retry')
  let writeId = readDurableDraftFields(sentKey)[content]
  let reply = writeId
    ? await readRememberedWrite(rememberedWriteHost(client, repo), method, writeId, {
        failWhenDisconnected: true
      })
    : null
  if (!reply) {
    ;({ reply } = await sendRememberedWrite(client, { method, repo }, async (host, id) => {
      writeId = id
      updateDurableDraftField(sentKey, content, id)
      await flushDurableDraftFields(sentKey)
      return send(host, id)
    }))
  }
  updateDurableDraftField(sentKey, content, (saved) => (saved === writeId ? '' : saved))
  return reply
}

type IssueCreate = {
  /** What was sent, which finds an earlier send of the same words. */
  sent: Parameters<typeof sendTaskCreate>[2]
  send: Parameters<typeof sendTaskCreate>[3]
  /** The created issue to open, or null when the host names none. Throws when it refused. */
  created: (reply: RpcResponse) => ActionableTaskItem | null
}

function hostedIssueCreate(
  source: 'github' | 'gitlab',
  repo: RepoSummary,
  title: string,
  body: string
): IssueCreate {
  const operation = source === 'github' ? githubIssueCreate : gitlabIssueCreate
  const selector = `id:${repo.id}`
  return {
    sent: {
      method: operation.operation.method,
      repo: selector,
      words: [repo.issueSourcePreference, title, body]
    },
    send: (host, clientWriteId) =>
      operation.request(host, { repo: selector, title, body, clientWriteId }),
    created: (reply) => {
      const created = operation.interpret(reply)
      if (created.ok === false) {
        throw new Error(
          created.error ??
            translate(
              'tasks.listErrors.createProviderIssueFailed',
              'Failed to create {{provider}} issue',
              { provider: source === 'github' ? 'GitHub' : 'GitLab' }
            )
        )
      }
      if (typeof created.number !== 'number') {
        return null
      }
      const issue = {
        id: `issue:${created.number}`,
        type: 'issue' as const,
        number: created.number,
        title,
        url: created.url ?? '',
        labels: [],
        updatedAt: new Date().toISOString(),
        author: null
      }
      return source === 'github'
        ? createGitHubTask(repo, { ...issue, state: 'open' })
        : createGitLabTask(repo, { ...issue, state: 'opened' })
    }
  }
}

function linearIssueCreateFor(
  team: LinearTeam,
  title: string,
  body: string,
  openColor: string
): IssueCreate {
  return {
    sent: {
      method: linearIssueCreate.operation.method,
      words: [team.workspaceId, team.id, title, body]
    },
    send: (host, clientWriteId) =>
      linearIssueCreate.request(host, {
        teamId: team.id,
        title,
        description: body.trim() || undefined,
        workspaceId: team.workspaceId,
        clientWriteId
      }),
    created: (reply) => {
      const result = linearIssueCreate.interpret(reply)
      if (result.ok === false || !result.id || !result.identifier) {
        throw new Error(
          result.error ??
            translate('tasks.listErrors.createLinearIssueFailed', 'Failed to create Linear issue')
        )
      }
      return createLinearTask({
        id: result.id,
        workspaceId: team.workspaceId,
        workspaceName: team.workspaceName,
        identifier: result.identifier,
        title: result.title ?? title,
        description: body.trim(),
        url: result.url ?? '',
        state: { name: 'Open', type: 'unstarted', color: openColor },
        team,
        labels: [],
        priority: 0,
        // A phone timestamp would make the first provider read look stale.
        updatedAt: ''
      })
    }
  }
}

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
    hostId,
    invalidateTaskStreams,
    keepCreateTeamId,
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
  const [createNotice, setCreateNotice] = useState<{ text: string; unconfirmed: boolean } | null>(
    null
  )
  // The tabs still switch while a create waits for the host, so it reloads the list shown by then.
  const loadTasksRef = useRef(loadTasks)
  useLayoutEffect(() => {
    loadTasksRef.current = loadTasks
  })
  const createTask = useCallback(async (): Promise<void> => {
    if (!client || !tasksSupported || !taskStateHydrated || creatingTask) {
      return
    }
    const title = createTitle.trim()
    if (!title) {
      return
    }
    setCreatingTask(true)
    setCreateNotice(null)
    try {
      let create: IssueCreate
      if (createSource === 'github' || createSource === 'gitlab') {
        const repo = hostedRepos.find((entry) => entry.id === createRepoId)
        if (!repo) {
          throw new Error(
            `Add a Git repository before creating a ${createSource === 'github' ? 'GitHub' : 'GitLab'} issue.`
          )
        }
        create = hostedIssueCreate(createSource, repo, title, createBody)
      } else {
        const team = linearTeams.find((entry) => entry.id === createTeamId)
        if (!team) {
          throw new Error(
            translate('tasks.listErrors.selectLinearTeam', 'Select a Linear team first.')
          )
        }
        keepCreateTeamId(team.id)
        create = linearIssueCreateFor(team, title, createBody, colors.accentBlue)
      }
      const task = create.created(await sendTaskCreate(client, hostId, create.sent, create.send))
      if (task) {
        setActionItem(task)
      }
      setShowCreateTask(false)
      // Text typed while the create ran, here or in a reopened sheet, is not what it sent.
      setCreateTitle((current) => (current === createTitle ? '' : current))
      setCreateBody((current) => (current === createBody ? '' : current))
      // A create confirmed after a reconnect still belongs to this host's lists.
      const sameHost = !clientRef || clientRef.current === client
      invalidateTaskStreams?.({ provider: createSource, activeConnection: sameHost })
      if (sameHost) {
        void loadTasksRef.current({ silent: true, joinStreams: true })
      }
    } catch (err) {
      triggerError()
      if (isWriteUnconfirmed(err)) {
        setCreateNotice({
          text: translate(
            'tasks.listErrors.createIssueUnconfirmed',
            'Not confirmed. Check the issues before creating it again.'
          ),
          unconfirmed: true
        })
        if (createSource === 'github') {
          readGitHubListsFresh(client)
        }
        return
      }
      const reason =
        err instanceof Error
          ? err.message
          : translate('tasks.listErrors.createTaskFailed', 'Failed to create task')
      setCreateNotice({ text: describeLoadError(reason, translate).message, unconfirmed: false })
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
    hostId,
    invalidateTaskStreams,
    keepCreateTeamId,
    linearTeams,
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
