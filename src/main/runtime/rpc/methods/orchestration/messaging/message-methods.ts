import { ORCHESTRATION_REPLY_METHOD } from './reply-method'
import { declarePersistentWorkerIdle } from '../../../../orchestration/db/worker-presence/persistent-worker-store'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { inspectedRunAccess, taskCreateAccess, taskUpdateAccess } from '../access/run-access-rules'
import type { TaskStatus } from '../../../../orchestration/db/orchestration-records'
import { exposeUtcTimestamp } from '../../../../orchestration/db/utc-timestamp'
import { abbreviateOrchestrationTasks } from '../../../../../../shared/orchestration/orchestration-task-summary'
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
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { runLifecycleWriteTransaction } from '../../../../orchestration/db/lifecycle-write-transaction-runner'
import { TaskUpdateParams } from './task-update-params'

export const ORCHESTRATION_MESSAGE_METHODS = [
  ORCHESTRATION_REPLY_METHOD,
  defineOrchestrationMethod({
    name: 'orchestration.inbox',
    permission: 'workspace',
    share: 'not-shared',
    params: InboxParams,
    access: { kind: 'reads', targets: { terminal: 'party', run: 'run' }, collection: true },
    handler: async (params, { runtime, signal }) => {
      const db = runtime.getOrchestrationDb()
      // Why: an empty list for a mistyped Run (or a `run:` mailbox address) reads as "no mail".
      if (params.run && !db.getRun(params.run)) {
        const hint = params.run.startsWith('run:')
          ? ' --run takes the bare Run id; --terminal takes the run:<id> mailbox.'
          : ''
        throw new OrchestrationError('run_not_found', `Run ${params.run} was not found.${hint}`)
      }
      // Return empty for stale/unknown handles because historical mail outlives handle deletion.
      const mailbox = params.terminal && resolveOrchestrationParty(params.terminal, db).address
      const messages: InboxReplyMessage[] = []
      let limit = params.limit ?? (mailbox === undefined && !params.pendingQuestions ? 20 : 100)
      let page: InboxReplyPage
      do {
        page = await orchestrationReader().read(
          db,
          'inboxReply',
          {
            mailbox,
            runId: params.run,
            pendingQuestions: params.pendingQuestions,
            limit,
            beforeSequence: messages.at(-1)?.sequence
          },
          signal
        )
        messages.push(...page.messages)
        limit -= page.messages.length
      } while (page.more)
      return { messages, count: messages.length }
    }
  }),

  defineOrchestrationMethod({
    name: 'orchestration.taskCreate',
    permission: 'workspace',
    share: 'not-shared',
    params: TaskCreateParams,
    access: {
      kind: 'writes',
      caller: 'callerTerminalHandle',
      targets: { run: 'run', parent: 'task', deps: 'task' },
      rule: taskCreateAccess
    },
    handler: (params, { orchestrationCaller, runtime }, { run, deps }) => {
      const db = runtime.getOrchestrationDb()
      // A handle-less session creates root Tasks: Task lineage is recorded by terminal only.
      const creatorHandle = params.callerTerminalHandle
        ? orchestrationCallerIdentity(runtime, {
            handle: params.callerTerminalHandle,
            session: orchestrationCaller,
            paneKey: null
          }).terminalHandle
        : null
      const creatorAuthority = creatorHandle
        ? runtime.getOrchestrationDispatchAuthority(creatorHandle)
        : null
      const task = db.createTask({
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
    params: TaskListParams,
    access: {
      kind: 'reads',
      caller: 'callerTerminalHandle',
      targets: { run: 'run' },
      collection: true,
      rule: inspectedRunAccess
    },
    handler: (params, { runtime }, { run }) => {
      const db = runtime.getOrchestrationDb()
      // Add nullable assignee_handle/dispatch_id without changing legacy non-dispatched rows.
      const joined = db.listTasksWithDispatch({
        status: params.status as TaskStatus,
        ready: params.ready,
        runId: run.id
      })
      const tasks = joined.map((row) => {
        const { assignee_handle, dispatch_id, ...base } = row
        if (base.status === 'dispatched') {
          return { ...base, assignee_handle, dispatch_id }
        }
        return base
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
    params: TaskUpdateParams,
    access: {
      kind: 'writes',
      caller: 'callerTerminalHandle',
      callerPane: 'senderPaneKey',
      targets: { id: 'task', run: 'run' },
      rule: taskUpdateAccess
    },
    handler: (params, { runtime, recordMutationReceipt }, grant) => {
      const db = runtime.getOrchestrationDb()
      if (grant.kind === 'note') {
        // The pause and its note commit together: a pause alone would mute a report unexplained.
        const updated = runLifecycleWriteTransaction(db.db, 'record_worker_note', () => {
          if (params.idle && !declarePersistentWorkerIdle(db, grant.dispatch.id)) {
            throw new OrchestrationError(
              'invalid_argument',
              `Dispatch ${grant.dispatch.id} was not started with --persistent. Send worker_done when the work is finished, or ask your coordinator. No effects were applied.`,
              { effectsApplied: false }
            )
          }
          return db.recordWorkerProgress({ dispatchId: grant.dispatch.id, note: params.note! })
        })
        const task = db.getTask(updated.task_id)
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
            undefined,
          ...(params.idle ? { idle: true } : {})
        }
        recordMutationReceipt?.(receipt)
        return receipt
      }
      const task = db.updateTaskStatus(params.id!, params.status!, params.result)
      if (!task) {
        throw new Error(`Task not found: ${params.id}`)
      }
      return { task }
    }
  })
]
