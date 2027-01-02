import { ORCHESTRATION_REPLY_METHOD } from './reply-method'
import { worktreeIdsEqual } from '#shared/worktree/id'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { resolveWorktreeHostRouting } from '../../../../workspaces/catalog/worktree-launch-host-repo'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { inspectedRunAccess, taskCreateAccess, taskUpdateAccess } from '../access/run-access-rules'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { TaskStatus } from '../../../../orchestration/db/orchestration-records'
import { exposeUtcTimestamp } from '../../../../orchestration/db/utc-timestamp'
import { abbreviateOrchestrationTasks } from '#shared/orchestration/orchestration-task-summary'
import { orchestrationCallerIdentity } from '../runs/run-scope'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { resolveOrchestrationParty } from '../../../../orchestration/addressing/orchestration-party'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import type {
  InboxReplyMessage,
  InboxReplyPage
} from '../../../../orchestration/db/messages/inbox-reply-read'
import {
  InboxParams,
  TaskCreateParams,
  TaskListParams
} from '#shared/rpc-contract/orchestration/orchestration-params'
import { roleMailboxesOf } from '../../../../orchestration/addressing/role-mailbox-reader'
import { TaskUpdateParams } from './task-update-params'

// Why: a mistyped Run or Dispatch, or one of another Orca, would read as "no mail". Handles may be long gone.
function assertRoleMailboxExists(db: OrchestrationDb, mailbox: string): void {
  const [role, id = ''] = mailbox.split(':')
  if (role === 'run' && !db.runs.getRunRaw(id)) {
    throw new OrchestrationError('run_not_found', `Run ${id} was not found.`)
  }
  // A paired Orca's Run has a local row, but its Dispatch only an attachment.
  if (
    role === 'dispatch' &&
    !db.dispatches.getDispatchContextById(id) &&
    !db.remoteAttachments.getRemoteDispatchAttachment(id)
  ) {
    throw new OrchestrationError('dispatch_not_found', `Dispatch ${id} was not found.`)
  }
}

async function resolveInboxWorktree(runtime: OrcaRuntimeService, selector: string) {
  const workspace = await runtime.parts.catalog.resolveWorkspaceSelector(selector, {
    matchFolders: true
  })
  const route = resolveWorktreeHostRouting(runtime.parts.catalog.listRepos(), workspace)
  if (route.kind !== 'resolved') {
    throw new Error('worktree_execution_host_unresolved')
  }
  // The default terminal list is capped. Mail can belong to any pane in this workspace.
  const { terminals } = await runtime.parts.queries.listTerminals(
    `id:${workspace.id}`,
    Number.MAX_SAFE_INTEGER,
    { includeVisualLayouts: false }
  )
  return {
    worktreeId: workspace.id,
    hostId: route.hostId,
    terminalHandles: terminals
      .filter(
        (terminal) =>
          terminal.executionHostId === route.hostId &&
          worktreeIdsEqual(terminal.worktreeId, workspace.id)
      )
      .map((terminal) => terminal.handle)
  }
}

export const ORCHESTRATION_MESSAGE_METHODS = [
  ORCHESTRATION_REPLY_METHOD,
  defineOrchestrationMethod({
    name: 'orchestration.inbox',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: InboxParams,
    // `id` is no target: a paired server's question is stored here too, and is read here.
    access: { kind: 'reads', targets: { terminal: 'party', run: 'run' }, collection: true },
    handler: async (params, { runtime, signal }) => {
      const db = runtime.parts.orchestration.getOrchestrationDb()
      // Why: an empty list for a mistyped Run (or a `run:` mailbox address) reads as "no mail".
      if (params.run && !db.runs.getRun(params.run)) {
        const hint = params.run.startsWith('run:')
          ? ' --run takes the bare Run id; --terminal takes the run:<id> mailbox.'
          : ''
        throw new OrchestrationError('run_not_found', `Run ${params.run} was not found.${hint}`)
      }
      // Return empty for stale/unknown handles because historical mail outlives handle deletion.
      const party = params.terminal ? resolveOrchestrationParty(params.terminal, db) : undefined
      const mailbox = party?.address
      const worktree = params.worktree
        ? await resolveInboxWorktree(runtime, params.worktree)
        : undefined
      const messages: InboxReplyMessage[] = []
      let limit = params.limit ?? (mailbox === undefined && !params.pendingQuestions ? 20 : 100)
      let page: InboxReplyPage
      do {
        page = await orchestrationReader().read(
          db,
          'inboxReply',
          {
            messageId: params.id,
            mailbox,
            runId: params.run,
            worktree,
            pendingQuestions: params.pendingQuestions,
            limit,
            beforeSequence: messages.at(-1)?.sequence
          },
          signal
        )
        messages.push(...page.messages)
        limit -= page.messages.length
      } while (page.more)
      if (mailbox && messages.length === 0) {
        assertRoleMailboxExists(db, mailbox)
      }
      // Why: mail to a Run or Dispatch mailbox reads as an empty personal inbox; name where it is.
      let otherMailboxes: string[] = []
      if (party && messages.length === 0 && !params.id && !params.pendingQuestions && !worktree) {
        const paneKey =
          (party.terminalHandle
            ? runtime.parts.records.getTerminalPaneKey(party.terminalHandle)
            : null) ?? party.paneKey
        const mailboxes = roleMailboxesOf(db, { ...party, paneKey })
        if (mailboxes.length > 0) {
          otherMailboxes = await orchestrationReader().read(
            db,
            'mailboxesHoldingMail',
            { mailboxes, runId: params.run },
            signal
          )
        }
      }
      return {
        messages,
        count: messages.length,
        ...(worktree ? { worktreeId: worktree.worktreeId } : {}),
        ...(otherMailboxes.length ? { otherMailboxes } : {})
      }
    }
  }),

  defineOrchestrationMethod({
    name: 'orchestration.taskCreate',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: TaskCreateParams,
    access: {
      kind: 'writes',
      caller: 'callerTerminalHandle',
      targets: { run: 'run', parent: 'task', deps: 'task' },
      rule: taskCreateAccess
    },
    handler: (params, { orchestrationCaller, runtime }, { run, deps }) => {
      const db = runtime.parts.orchestration.getOrchestrationDb()
      // A handle-less session creates root Tasks: Task lineage is recorded by terminal only.
      const creatorHandle = params.callerTerminalHandle
        ? orchestrationCallerIdentity(runtime, {
            handle: params.callerTerminalHandle,
            session: orchestrationCaller,
            paneKey: null
          }).terminalHandle
        : null
      const creatorAuthority = creatorHandle
        ? runtime.parts.orchestration.getOrchestrationDispatchAuthority(creatorHandle)
        : null
      const task = db.tasks.createTask({
        spec: params.spec,
        taskTitle: params.taskTitle,
        displayName: params.displayName,
        deps,
        parentId: params.parent,
        createdByTerminalHandle: creatorHandle ?? undefined,
        ...(creatorAuthority?.paneKey && creatorAuthority.processIncarnation
          ? {
              createdByPaneKey: creatorAuthority.paneKey,
              createdByProcessIncarnation: creatorAuthority.processIncarnation,
              createdByRunGeneration: run.consumer_generation
            }
          : {}),
        runId: run.id
      })
      return { task }
    }
  }),

  defineOrchestrationMethod({
    name: 'orchestration.taskList',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: TaskListParams,
    access: {
      kind: 'reads',
      caller: 'callerTerminalHandle',
      targets: { run: 'run' },
      collection: true,
      rule: inspectedRunAccess
    },
    handler: (params, { runtime }, { run }) => {
      const db = runtime.parts.orchestration.getOrchestrationDb()
      // Add nullable assignee_handle/dispatch_id without changing legacy non-dispatched rows.
      const joined = db.tasks.listTasksWithDispatch({
        status: params.status as TaskStatus,
        ready: params.ready,
        runId: run.id
      })
      const tasks = joined.map((row) => {
        const { assignee_handle, dispatch_id, failed_attempt_status, last_failure, ...base } = row
        return {
          ...base,
          ...(base.status === 'dispatched' ? { assignee_handle, dispatch_id } : {}),
          ...(failed_attempt_status ? { failed_attempt_status, last_failure } : {})
        }
      })
      return {
        runId: run.id,
        legacyReadOnly: run.legacy === 1,
        tasks: params.brief ? abbreviateOrchestrationTasks(tasks) : tasks,
        count: tasks.length
      }
    }
  }),

  defineOrchestrationMethod({
    name: 'orchestration.taskUpdate',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: TaskUpdateParams,
    access: {
      kind: 'writes',
      caller: 'callerTerminalHandle',
      callerPane: 'senderPaneKey',
      targets: { id: 'task', run: 'run' },
      rule: taskUpdateAccess
    },
    handler: (params, { runtime, recordMutationReceipt }, grant) => {
      const db = runtime.parts.orchestration.getOrchestrationDb()
      if (grant.kind === 'note') {
        const updated = db.workerProgress.recordWorkerProgress({
          dispatchId: grant.dispatch.id,
          note: params.note!
        })
        const task = db.tasks.getTask(updated.task_id)
        if (!task) {
          throw new Error(`Task not found: ${updated.task_id}`)
        }
        const receipt = {
          task,
          dispatchId: updated.id,
          progressNote: updated.progress_note ?? params.note!,
          progressUpdatedAt:
            exposeUtcTimestamp(updated.progress_updated_at) ??
            updated.progress_updated_at ??
            undefined
        }
        recordMutationReceipt?.(receipt)
        return receipt
      }
      const task = db.taskStatus.updateTaskStatus(params.id!, params.status!, params.result)
      if (!task) {
        throw new Error(`Task not found: ${params.id}`)
      }
      return { task }
    }
  })
]
