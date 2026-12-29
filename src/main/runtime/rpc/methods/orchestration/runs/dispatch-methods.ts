import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { salvagedOptional } from '#shared/validation/zod-salvage'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { dispatchAccess } from '../access/run-access-rules'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { workerStartOptions } from '../../../../orchestration/workers/launch/worker-launch-observation'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { currentRemoteAttempt } from '../../../../orchestration/db/remote-owned/remote-placements'
import { remoteWorkerShow } from '../../../../orchestration/federation/remote-owned/remote-owned-reads'
import { buildDispatchPreamble } from '../../../../orchestration/workers/launch/worker-dispatch-preamble'
import {
  buildWindowsDispatchBriefPointerForTarget,
  shouldUseWindowsDispatchBriefPointer
} from '../../../../orchestration/workers/launch/dispatch-brief-delivery'
import { ORCHESTRATION_BRIEF_METHOD } from './dispatch-brief-method'
import {
  localOrchestrationCliCommand,
  resolveDispatchCliTarget
} from '../../../../orchestration/workers/launch/orchestration-cli-command'
import { sendAgentTurn } from '../../../../orchestration/turn-delivery/send-agent-turn'
import { resolveDispatchCreator, startingDispatchCreator } from './dispatch-creator'
import {
  injectRejectedError,
  taskNotStartableError
} from '../../../../orchestration/coordinator/dispatch/task-dispatch-refusal'
import {
  DispatchParams,
  DispatchShowParams
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { formatOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import {
  orcaSessionIdOrHandle,
  resolveDispatchAssigneeParty
} from '../../../../orchestration/addressing/orchestration-party'
import {
  admitChatAssignee,
  refuseChatInStoppedDistro,
  chatAssigneeOf,
  refuseChatSelfAssignment
} from '../chat-assignee-admission'
import { sendChatTask } from '../chat-task-delivery'
import { dispatchTaskSource } from '../../../../orchestration/coordinator/dispatch/dispatch-task-source'
import type { TerminalAgent } from '../../../../../../shared/agent-status/identity/terminal-agent'
import { startedWorkIsFor } from '../../../../../bots/turns/bot-read-for'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { errorMessage } from '../../../../../../shared/errors/error-message'

export const ORCHESTRATION_DISPATCH_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.dispatch',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: DispatchParams,
    access: {
      kind: 'writes',
      caller: 'from',
      targets: { task: 'task', to: 'party', run: 'run' },
      rule: dispatchAccess
    },
    handler: async (
      params,
      {
        orchestrationCaller,
        runtime,
        revalidateLegacyCoordinator,
        orchestrationMutation,
        callerScope
      },
      { task }
    ) => {
      const db = runtime.parts.orchestration.getOrchestrationDb()
      const assigneeParty = params.to ? resolveDispatchAssigneeParty(params.to, db) : undefined
      const assignee = assigneeParty?.address
      // A chat has no pane, process or agent to probe: it is reached as mail to it is.
      const chatAssignee = assigneeParty ? chatAssigneeOf(assigneeParty) : null
      const chatSession = chatAssignee ? await admitChatAssignee(runtime, chatAssignee, db) : null

      // Dry-run previews without state changes; skip readiness and use a placeholder Dispatch id.
      if (params.dryRun) {
        const maxDepth = runtime.parts.orchestration.getNestedWorkerMaxDepth()
        const previewDepth = db.dispatchDepth.resolveChildDispatchDepth(
          resolveDispatchCreator(runtime, params.from, orchestrationCaller),
          maxDepth
        )
        const preamble = buildDispatchPreamble({
          taskId: task.id,
          dispatchId: 'ctx_dryrun',
          canDispatchSubWorkers: previewDepth < maxDepth,
          taskSpec: task.spec,
          coordinatorHandle: orcaSessionIdOrHandle(params.from ?? 'coordinator', db),
          workerHandle: assignee ? orcaSessionIdOrHandle(assignee, db) : 'worker',
          devMode: params.devMode,
          ...(assignee
            ? runtime.parts.orchestration.getTerminalOrchestrationCliTarget(assignee)
            : { cliCommand: localOrchestrationCliCommand() })
        })
        return { dispatch: null, injected: false, dryRun: true, preamble }
      }

      if (!assignee) {
        throw new Error('Missing --to')
      }
      const to = assignee

      if (task.status !== 'ready') {
        throw taskNotStartableError(
          db,
          `Task ${params.task} is ${task.status}; only ready tasks can be dispatched`,
          task
        )
      }

      // A structured worker's chat keeps the pane and process its custody is held under.
      const sessionOnly = assigneeParty?.terminalHandle === null
      const dispatchAuthority = sessionOnly
        ? null
        : runtime.parts.orchestration.getOrchestrationDispatchAuthority(to)
      const assigneePaneKey = sessionOnly
        ? undefined
        : (dispatchAuthority?.paneKey ?? runtime.parts.records.getTerminalPaneKey(to) ?? undefined)
      const processIncarnation =
        dispatchAuthority?.paneKey && dispatchAuthority.processIncarnation
          ? dispatchAuthority.processIncarnation
          : undefined
      // Resolve dispatch authority on both sides; pane lookup alone misses window-graph-only handles.
      const callerPane = params.from
        ? (runtime.parts.orchestration.getOrchestrationDispatchAuthority(params.from)?.paneKey ??
          runtime.parts.records.getTerminalPaneKey(params.from) ??
          null)
        : null
      if (params.inject && chatAssignee) {
        // The session wins over `--from`, so a chat calling with none is still refused here.
        refuseChatSelfAssignment({
          sessionId: chatAssignee,
          coordinatorSessionId: orchestrationCaller?.orcaSessionId,
          remedy: 'Dispatch to a different agent, or use worker-start to create one.'
        })
      }
      if (
        params.inject &&
        params.from &&
        (to === params.from || (assigneePaneKey != null && assigneePaneKey === callerPane))
      ) {
        // Refuse self-injected preambles to avoid endless self-answering; context-only topology dispatch remains legal.
        throw new OrchestrationError(
          'terminal_is_coordinator',
          `Terminal ${to} is this coordinator's own terminal. Dispatch to a different agent pane, or use worker-start to create one.`
        )
      }

      const startedFor = await startedWorkIsFor(
        runtime,
        sessionCallerOf(orchestrationCaller)?.sessionId
      )
      // Require a detected agent before injection so a bare shell cannot execute the preamble.
      let observedAgent: TerminalAgent | null = null
      if (params.inject && !chatAssignee) {
        const hasAgent = await runtime.parts.agents.isTerminalRunningAgent(to, {
          onObservedAgent: (agent) => {
            observedAgent = agent
          }
        })
        if (!hasAgent) {
          throw injectRejectedError(to, 'no_agent_detected')
        }
      }

      if (params.inject && !sessionOnly && (!assigneePaneKey || !processIncarnation)) {
        throw new OrchestrationError(
          'stable_pane_required',
          `Terminal ${to} has no stable pane/process incarnation for lifecycle authority.`
        )
      }

      if (params.inject && chatSession) {
        await refuseChatInStoppedDistro(chatSession.sessionId)
      }

      revalidateLegacyCoordinator?.()
      const ctx = db.dispatches.createDispatchContext({
        taskId: params.task,
        assigneeHandle: to,
        assigneePaneKey,
        launchTokenHash: dispatchAuthority?.launchTokenHash ?? undefined,
        processIncarnation,
        hostScope: dispatchAuthority?.hostScope
          ? JSON.stringify(dispatchAuthority.hostScope)
          : null,
        creator: startingDispatchCreator(
          runtime,
          params.from,
          orchestrationCaller,
          callerScope,
          startedFor
        ),
        maxDepth: runtime.parts.orchestration.getNestedWorkerMaxDepth()
      })

      // Build after ctx so worker_done carries this Dispatch's real id.
      const cliTarget = resolveDispatchCliTarget(
        runtime.parts.orchestration.getTerminalOrchestrationCliTarget(to),
        observedAgent
      )
      const preamble = buildDispatchPreamble({
        taskId: task.id,
        dispatchId: ctx.id,
        canDispatchSubWorkers: ctx.depth < runtime.parts.orchestration.getNestedWorkerMaxDepth(),
        taskSpec: task.spec,
        coordinatorHandle: orcaSessionIdOrHandle(params.from ?? 'coordinator', db),
        workerHandle: orcaSessionIdOrHandle(to, db),
        devMode: params.devMode,
        ...cliTarget
      })

      let injected = false
      let prompt
      if (params.inject) {
        try {
          if (chatAssignee) {
            const from = dispatchTaskSource({
              db,
              dispatch: ctx,
              from: params.from,
              senderSnapshot: (party, reported) =>
                runtime.parts.mail.orchestrationSenderNames.snapshotOf(party, reported)
            })
            await sendChatTask({ db, dispatch: ctx, from, preamble })
          } else {
            const usesBriefPointer = shouldUseWindowsDispatchBriefPointer({
              runsOnNativeWindows: cliTarget.runsOnNativeWindows
            })
            if (usesBriefPointer && cliTarget.runsInAntigravity !== undefined) {
              db.dispatchBriefs.recordDispatchBriefContext(ctx.id, {
                runsInAntigravity: cliTarget.runsInAntigravity
              })
            }
            const turn = usesBriefPointer
              ? {
                  purpose: 'dispatch-brief-pointer' as const,
                  body: buildWindowsDispatchBriefPointerForTarget(
                    ctx.id,
                    cliTarget,
                    params.devMode,
                    runtime.parts.host
                  ),
                  operationId: orchestrationMutation?.requestId ?? ctx.id
                }
              : {
                  purpose: 'dispatch-preamble' as const,
                  body: preamble,
                  operationId: orchestrationMutation?.requestId ?? ctx.id
                }
            prompt = await sendAgentTurn({
              kind: 'terminal',
              input: runtime.parts.input,
              handle: to,
              refuseComposerDraft: true,
              turn
            })
          }
          injected = true
        } catch (err) {
          // Unknown delivery may still be running; keep Dispatch open for its report or explicit abandon.
          if (!(err instanceof OrchestrationError && err.code === 'operation_unknown')) {
            db.dispatchCompletion.failDispatch(ctx.id, errorMessage(err))
          }
          throw err
        }
      }

      // Opt into returning the preamble to avoid hundreds of unnecessary response bytes.
      if (params.returnPreamble) {
        return {
          dispatch: ctx,
          injected,
          preamble,
          ...(prompt?.prompt ? { prompt: prompt.prompt } : {})
        }
      }
      return { dispatch: ctx, injected, ...(prompt?.prompt ? { prompt: prompt.prompt } : {}) }
    }
  }),

  defineOrchestrationMethod({
    name: 'orchestration.dispatchShow',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: DispatchShowParams,
    access: { kind: 'reads', targets: { task: 'task' } },
    handler: async (params, { runtime }) => {
      const db = runtime.parts.orchestration.getOrchestrationDb()
      if (!params.task) {
        throw new Error('Missing --task')
      }
      // A paired retry can supersede a failed local dispatch. Preamble previews stay local.
      const remote = !params.preamble && currentRemoteAttempt(db, params.task)
      if (remote) {
        const { dispatch } = await remoteWorkerShow(runtime, remote)
        return { dispatch }
      }
      const ctx = db.dispatches.getDispatchContext(params.task)
      const launch = ctx ? readDispatchLaunchReceipt(db, ctx.id) : undefined

      // Why: the preamble is derived from the current task spec, so it can be regenerated deterministically even after dispatch completes.
      if (params.preamble) {
        const task = db.tasks.getTask(params.task)
        if (!task) {
          throw new Error(`Task not found: ${params.task}`)
        }
        const workerHandle = ctx?.assignee_handle ?? 'worker'
        // Only a pre-dispatch preview may use the inspecting caller as a stand-in.
        const coordinatorHandle = ctx?.creator_orca_session_id
          ? formatOrcaSessionAddress(ctx.creator_orca_session_id)
          : orcaSessionIdOrHandle((ctx ? ctx.creator_handle : params.from) ?? 'coordinator', db)
        const preamble = buildDispatchPreamble({
          taskId: task.id,
          // Use the real Dispatch id for matching previews; use a placeholder before dispatch.
          dispatchId: ctx?.id ?? 'ctx_preview',
          canDispatchSubWorkers:
            (ctx?.depth ?? 1) < runtime.parts.orchestration.getNestedWorkerMaxDepth(),
          taskSpec: task.spec,
          coordinatorHandle,
          workerHandle: orcaSessionIdOrHandle(workerHandle, db),
          devMode: params.devMode,
          ...(ctx
            ? runtime.parts.orchestration.getTerminalOrchestrationCliTarget(workerHandle)
            : { cliCommand: localOrchestrationCliCommand() })
        })
        return { dispatch: ctx ?? null, preamble, ...(launch ? { launch } : {}) }
      }

      return { dispatch: ctx ?? null, ...(launch ? { launch } : {}) }
    }
  }),

  ORCHESTRATION_BRIEF_METHOD
]

const DispatchLaunchSelectionSchema = lazyZodSchema(() =>
  z.object({
    agent: z.string().nullable().optional(),
    model: z.string().nullable().optional(),
    effort: z.string().nullable().optional()
  })
)

const DispatchLaunchReceiptSchema = lazyZodSchema(() =>
  z
    .object({
      requested: DispatchLaunchSelectionSchema.optional(),
      effective: DispatchLaunchSelectionSchema.extend({
        savedArguments: z.array(z.string()).optional()
      })
        .nullable()
        .optional(),
      effectiveSource: salvagedOptional('effectiveSource', z.enum(['session', 'unavailable'])),
      routing: z
        .object({
          reason: z.string().optional(),
          rewritten: z.boolean(),
          agentRewritten: z.boolean().optional(),
          preferences: z
            .object({
              model: z.string().nullable(),
              effort: z.string().nullable()
            })
            .optional()
        })
        .optional()
    })
    .refine(
      (value) =>
        value.requested !== undefined ||
        value.effective !== undefined ||
        value.routing !== undefined,
      'Empty launch receipt'
    )
)

function readDispatchLaunchReceipt(db: OrchestrationDb, dispatchId: string) {
  const raw = db.workerDispatches.getWorkerDispatch(dispatchId)?.start_options
  if (!raw) {
    return undefined
  }
  const parsed = DispatchLaunchReceiptSchema.safeParse(workerStartOptions(raw).launch)
  return parsed.success ? parsed.data : undefined
}
