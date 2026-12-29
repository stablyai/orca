import type { z } from 'zod'
import type { RpcContext } from '../../../core'
import { defineOrchestrationStreamingMethod } from '../access/orchestration-method-access'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { CheckParams } from '#shared/rpc-contract/orchestration/orchestration-params'
import {
  ORCHESTRATION_UNBOUND_RUN_ID,
  orchestrationSkillRecoveryData
} from '#shared/orchestration/orchestration-rpc-contract'
import { ORCHESTRATION_MESSAGE_WAIT_DEFAULT_TIMEOUT_MS } from '#shared/orchestration/mailbox/orchestration-message-wait-timeout'
import { parseMessageTypes } from '../routing'
import {
  hasRunBindingKey,
  sessionCallerOf
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import { orchestrationCallerIdentity, resolveRunScope } from '../runs/run-scope'
import { resolveWorkerReporterIdentity } from '../../../../orchestration/workers/reports/reminted-worker-reporter'
import {
  callerHoldsDispatch,
  dispatchFenced,
  findCheckedDispatch,
  isSupersededDispatch,
  namedDispatchRefused
} from './dispatch-mailbox-fence'
import { currentRunCoordinatorOrcaSessionId } from '../../../../orchestration/db/runs/run-coordinator-orca-session'
import { resolveCheckMailAudience, resolveRunMailboxAudienceReader } from './check-mail-audience'
import { readAudienceFilteredDirectMessages } from './check-direct-audience'
import type { MessageType } from '../../../../orchestration/db/orchestration-records'

function resolveCheckFollowTarget(
  params: z.output<typeof CheckParams>,
  ctx: RpcContext,
  typeFilter: MessageType[] | undefined
) {
  const { orchestrationCompatibilityEvidence: evidence, orchestrationCaller, runtime } = ctx
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const handle = params.terminal ?? 'unknown'
  const reporter = resolveWorkerReporterIdentity(runtime, db, {
    from: handle,
    authority: undefined,
    sessionCaller: orchestrationCaller,
    evidence
  })
  if (reporter.unrecoveredStaleWorker()) {
    throw new OrchestrationError('dispatch_inactive', `Terminal ${handle} is no longer live.`)
  }
  const caller = orchestrationCallerIdentity(runtime, {
    handle,
    session: orchestrationCaller,
    paneKey: reporter.paneKey ?? params.terminalPaneKey
  })
  const paneKey = caller.paneKey ?? undefined
  const reader = sessionCallerOf(orchestrationCaller)
  const { recovered } = reporter
  const { records } = runtime.parts
  const livePane = records.getTerminalPaneKey(handle)
  const incarnation = records.getTerminalProcessIncarnation(handle)
  const revalidateCaller = (): void => {
    if (
      records.getTerminalPaneKey(handle) !== livePane ||
      records.getTerminalProcessIncarnation(handle) !== incarnation ||
      (recovered && reporter.processIncarnation() === null)
    ) {
      throw new OrchestrationError('consumer_fenced', 'Mailbox caller replaced.')
    }
  }
  const unboundOnly = params.run === ORCHESTRATION_UNBOUND_RUN_ID
  const boundRun = hasRunBindingKey(caller)
    ? db.runs.getCurrentRunForCoordinator(caller)
    : undefined
  if (!unboundOnly && !params.dispatch && (params.run || boundRun)) {
    const scope = (runId?: string) =>
      resolveRunScope(runtime, {
        runId,
        callerTerminalHandle: handle,
        callerPaneKey: paneKey,
        callerSession: orchestrationCaller,
        requireCurrentConsumer: true,
        callerEvidence: evidence
      })
    const run = scope(params.run)
    const gen = run.consumer_generation
    runtime.parts.orchestration.ensureOrchestrationFederationRelay(run.id)
    const sessionId = reader?.sessionId ?? currentRunCoordinatorOrcaSessionId(run) ?? undefined
    const audience = resolveRunMailboxAudienceReader({
      runtime,
      db,
      runId: run.id,
      consumerGeneration: gen,
      sessionId
    })
    return {
      mailbox: `run:${run.id}`,
      runId: run.id,
      named: undefined,
      revalidate: () => {
        revalidateCaller()
        if (
          (!params.run && db.runs.getCurrentRunForCoordinator(caller)?.id !== run.id) ||
          scope(run.id).consumer_generation !== gen
        ) {
          throw new OrchestrationError('consumer_fenced', 'Mailbox consumer replaced.')
        }
      },
      unreadIds: () =>
        (audience
          ? audience.readPeek(50, typeFilter)
          : db.runDeliveries.getUnreadRunMailbox(run.id, 50, typeFilter)
        ).map((m) => m.id)
    }
  }
  const active = findCheckedDispatch(db, { handle, paneKey, named: params.dispatch })
  const findRemote = () =>
    paneKey ? db.remoteStops.findActiveRemoteAttachmentForPane(paneKey) : undefined
  const remote = active ? undefined : findRemote()
  if (params.dispatch && !active && remote?.dispatch_id !== params.dispatch) {
    throw namedDispatchRefused(params.dispatch)
  }
  const attachmentOk = (dispatchId: string) =>
    (!recovered || dispatchId === recovered.dispatchId) &&
    db.remoteAuthority.isRemoteAttachmentProcessCurrent({
      dispatchId,
      paneKey: paneKey ?? null,
      processIncarnation: reporter.processIncarnation()
    })
  if (remote && !attachmentOk(remote.dispatch_id)) {
    throw new OrchestrationError(
      'dispatch_inactive',
      `Dispatch ${remote.dispatch_id} is no longer attached to this worker.`
    )
  }
  if ((active || remote) && !unboundOnly) {
    const id = active?.id ?? remote!.dispatch_id
    const gen = active?.consumer_generation ?? remote!.consumer_generation
    const mailbox = `dispatch:${id}`
    return {
      mailbox,
      runId: undefined,
      named: params.dispatch !== undefined,
      revalidate: () => {
        revalidateCaller()
        const cur = active
          ? findCheckedDispatch(db, { handle, paneKey, named: params.dispatch })
          : findRemote()
        const currentProcess =
          !recovered ||
          db.workerStops.isDispatchProcessCurrent({
            dispatchId: recovered.dispatchId,
            paneKey: recovered.paneKey,
            processIncarnation: reporter.processIncarnation()
          })
        const ok =
          cur &&
          cur.consumer_generation === gen &&
          (active
            ? 'id' in cur && cur.id === id && callerHoldsDispatch(cur, paneKey) && currentProcess
            : 'dispatch_id' in cur && cur.dispatch_id === id && attachmentOk(id))
        if (!ok) {
          throw dispatchFenced()
        }
      },
      unreadIds: () => db.inbox.getUnreadMessages(mailbox, typeFilter).map((m) => m.id)
    }
  }
  const settled = db.dispatchLookup.getLatestDispatchForTerminal(handle)
  if (settled && isSupersededDispatch(settled)) {
    throw dispatchFenced()
  }
  if (!hasRunBindingKey(caller)) {
    throw new OrchestrationError(
      'stable_pane_required',
      `Terminal ${handle} has no live pane and no active Dispatch.`,
      orchestrationSkillRecoveryData()
    )
  }
  const runId = unboundOnly ? ORCHESTRATION_UNBOUND_RUN_ID : undefined
  const sessionId = reader?.sessionId
  const audience = resolveCheckMailAudience(runtime, sessionId)
  return {
    mailbox: handle,
    runId: undefined,
    named: undefined,
    revalidate: () => {
      revalidateCaller()
      if (
        (!unboundOnly && db.runs.getCurrentRunForCoordinator(caller)) ||
        db.dispatchLookup.getActiveDispatchForIdentity(handle, paneKey) ||
        findRemote()
      ) {
        throw new OrchestrationError('consumer_fenced', 'Direct mailbox ownership changed.')
      }
    },
    unreadIds: () =>
      (audience && sessionId
        ? readAudienceFilteredDirectMessages({
            runtime,
            db,
            handle,
            sessionId,
            audience,
            typeFilter,
            runId
          })
        : db.inbox
            .getUnreadMessages(handle, typeFilter, { excludeRunOwnedDirect: true })
            .filter((m) => runId === undefined || m.run_id === runId)
      ).map((m) => m.id)
  }
}

export const ORCHESTRATION_CHECK_FOLLOW_METHODS = [
  defineOrchestrationStreamingMethod({
    name: 'orchestration.checkFollow',
    access: {
      kind: 'writes',
      caller: 'terminal',
      callerPane: 'terminalPaneKey',
      targets: { run: 'run', dispatch: 'dispatch' },
      collection: true
    },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: CheckParams,
    handler: async (params, ctx, emit) => {
      if (params.peek === true || params.all === true || params.unread === false) {
        throw new OrchestrationError(
          'invalid_argument',
          '--follow only works with consuming reads; omit --peek and --all.'
        )
      }
      const { runtime, signal } = ctx
      const db = runtime.parts.orchestration.getOrchestrationDb()
      const typeFilter = parseMessageTypes(params.types)
      const target = resolveCheckFollowTarget(params, ctx, typeFilter)
      target.revalidate()
      const held = runtime.parts.input.messageWaiters.hold(target.mailbox, {
        typeFilter,
        named: target.named,
        signal
      })
      const envLimit = Number(process.env.ORCA_E2E_CHECK_FOLLOW_UNREAD_LIMIT_MS)
      const limitMs = envLimit >= 50 ? envLimit : ORCHESTRATION_MESSAGE_WAIT_DEFAULT_TIMEOUT_MS
      const done = Promise.withResolvers<'cancelled' | 'fenced' | 'dead_reader'>()
      let staleId: string | undefined
      let staleSince = 0
      let deadTimer: NodeJS.Timeout | undefined
      const syncDeadReader = (): void => {
        if (signal?.aborted) {
          return done.resolve('cancelled')
        }
        try {
          target.revalidate()
        } catch {
          return done.resolve('fenced')
        }
        const ids = target.unreadIds()
        const now = Date.now()
        if (!ids.length) {
          clearTimeout(deadTimer)
          deadTimer = undefined
          staleId = undefined
        } else if (!staleId || !ids.includes(staleId)) {
          clearTimeout(deadTimer)
          deadTimer = undefined
          staleId = ids[0]
          staleSince = now
        } else if (now - staleSince >= limitMs) {
          return done.resolve('dead_reader')
        }
        if (ids.length && !deadTimer) {
          deadTimer = setTimeout(syncDeadReader, Math.max(1, limitMs - (now - staleSince)))
          deadTimer.unref?.()
        }
      }
      held.onWake(syncDeadReader)
      void held.waitForCancel().then(() => done.resolve('cancelled'))
      try {
        syncDeadReader()
        emit({ ready: true, mailbox: target.mailbox })
        const end = await done.promise
        if (!signal?.aborted) {
          emit(end === 'dead_reader' ? { timedOut: true } : { cancelled: true })
        }
      } finally {
        clearTimeout(deadTimer)
        held.release()
        try {
          const opt = target.mailbox.startsWith('dispatch:')
            ? undefined
            : { excludeRunOwnedDirect: true }
          const rows = target.runId
            ? db.runDeliveries.getUnreadRunMailbox(target.runId, 100)
            : db.inbox.getUnreadMessages(target.mailbox, undefined, opt)
          const types = [...new Set(rows.map((m) => m.type))]
          if (types.length) {
            runtime.parts.input.messageWaiters.notifyRouted(target.mailbox, types)
            runtime.parts.mail.deliverPendingMessagesForHandle(target.mailbox)
          }
        } catch {}
      }
    }
  })
]
