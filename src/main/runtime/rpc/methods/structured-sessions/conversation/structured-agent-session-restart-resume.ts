// Build durable-record access lazily and scope every restart offer action to agents this client renders.
// Listing spends no offer; resume re-derives eligibility from host state, never trusts supplied ids.

import {
  automationRunTurnEnded,
  isFinalAutomationRunStatus
} from '#shared/automations/history/automation-run'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import { defineMethod, type RpcContext } from '../../../core'
import { defineLayoutWriteMethod } from '../../../layout-write-method'
import {
  ensureStructuredHostInstalled,
  requireStructuredHost,
  requireStructuredSessionHost,
  structuredCallerFor
} from '../creation/structured-agent-session-gate'
import {
  RestartLaunchSettledParams,
  RestartOfferListParams,
  RestartResumableParams,
  RestartResumeParams
} from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { ContinueInterruptedParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-continue-params'
import { structuredAgentsReadBy } from '../structured-agent-session-policy'
import { restartRowsFor } from '../../../../../native-chat/agent-session-wire/recovery/structured-agent-session-restart-resume-set'
import {
  continueRestartOffers,
  dismissRestartOffers,
  listRestartOffers
} from './terminal-worker-restart-offer-rows'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

// Reused chats can have later work, including work unrelated to the automation. Group the
// offers for inspection only. Never change eligibility, continuation or dismissal from history.
function finishedAutomationChats(
  ctx: RpcContext,
  sessions: RpcResultByMethod['agentSession.restartResumable']['sessions']
): string[] | undefined {
  const runs = ctx.runtime.parts.commands.automationController.getRunsSnapshot()
  if (!runs) {
    return undefined
  }
  const chats = new Set(
    sessions.filter((row) => row.surface !== 'terminal').map((row) => row.sessionId)
  )
  if (chats.size === 0) {
    return []
  }
  const finished = new Set<string>()
  for (const run of runs) {
    const id = run.chatSessionId
    if (!id || !chats.has(id)) {
      continue
    }
    if (!isFinalAutomationRunStatus(run.status)) {
      chats.delete(id)
      finished.delete(id)
    } else if (automationRunTurnEnded(run) && !run.notStarted && !run.handledInTurn) {
      finished.add(id)
    }
  }
  return [...finished]
}

export const STRUCTURED_AGENT_SESSION_RESTART_RESUME_METHODS = [
  defineMethod({
    name: 'agentSession.restartResumable',
    permission: 'workspace',
    share: 'not-shared',
    // History's interrupted-chats banner and its Resume all; phones gate on agent-session.restart-resume.phone.v1.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: RestartOfferListParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.restartResumable']> => {
      await ensureStructuredHostInstalled(ctx)
      const host = requireStructuredHost(ctx)
      const audience = structuredAgentsReadBy(ctx, host.reads.knownAgentIds())
      const sessions = await listRestartOffers(
        ctx.runtime.parts.recovery.terminalWorkerRestartOffers,
        host,
        audience
      )
      const finishedAutomationSessionIds = params.includeAutomationHistory
        ? finishedAutomationChats(ctx, sessions)
        : undefined
      return {
        sessions,
        ...(finishedAutomationSessionIds ? { finishedAutomationSessionIds } : {}),
        // Acted-on offers whose agent did not carry on. Optional on the wire; older clients ignore it.
        failed: await host.restartResume.listFailures(audience)
      }
    }
  }),
  defineMethod({
    // Explicit dismissal abandons markers; dialog close only snoozes so the status-bar offer remains.
    name: 'agentSession.restartResumableDismiss',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: RestartResumableParams,
    handler: async (
      params,
      ctx
    ): Promise<RpcResultByMethod['agentSession.restartResumableDismiss']> => {
      await ensureStructuredHostInstalled(ctx)
      const host = requireStructuredHost(ctx)
      // Offers this client was never shown stay for a client that can show them.
      const audience = structuredAgentsReadBy(ctx, host.reads.knownAgentIds())
      const dismissed = await dismissRestartOffers(
        ctx.runtime.parts.recovery.terminalWorkerRestartOffers,
        host,
        params.sessionIds,
        audience
      )
      if (params.sessionIds === undefined) {
        // Dismissal already removed everything this client sees; another read adds only a post-success failure point.
        return { dismissed, sessions: [], failed: [] }
      }
      return {
        dismissed,
        sessions: await listRestartOffers(
          ctx.runtime.parts.recovery.terminalWorkerRestartOffers,
          host,
          audience
        ),
        failed: await host.restartResume.listFailures(audience)
      }
    }
  }),
  defineLayoutWriteMethod({
    // Reattach and ask agents to continue, for prompt/settings resume; legacy restartResume sends nothing.
    name: 'agentSession.restartContinue',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: RestartResumeParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.restartContinue']> => {
      await ensureStructuredHostInstalled(ctx)
      const host = requireStructuredHost(ctx)
      return continueRestartOffers(
        ctx.runtime.parts.recovery.terminalWorkerRestartOffers,
        host,
        params.sessionIds,
        structuredCallerFor(ctx).callerKey,
        structuredAgentsReadBy(ctx, host.reads.knownAgentIds()),
        (sessionIds) => ctx.runtime.parts.chats.projectVisibleStructuredAgentSessionTabs(sessionIds)
      )
    }
  }),
  defineMethod({
    // The runtime continues what a restart cut off; clients wait for it before offering the rest.
    name: 'agentSession.restartLaunchSettled',
    permission: 'workspace',
    share: 'not-shared',
    // A paired window waits on the host's own launch continuation before offering the rest.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: RestartLaunchSettledParams,
    handler: async (
      params,
      ctx
    ): Promise<RpcResultByMethod['agentSession.restartLaunchSettled']> => {
      const launch = ctx.runtime.parts.chats.structuredAgentSessionLaunchContinuation
      const caller = structuredCallerFor(ctx).callerKey
      if (params.until === 'taken') {
        const taken = await (ctx.caller?.kind === 'paired-device'
          ? launch.takenBy(caller)
          : launch.taken)
        if (taken.length === 0) {
          return { sessions: [] }
        }
        await ensureStructuredHostInstalled(ctx)
        const host = requireStructuredHost(ctx)
        return {
          sessions: restartRowsFor(taken, structuredAgentsReadBy(ctx, host.reads.knownAgentIds()))
        }
      }
      const { continued, answer } = await launch.done
      // 'settled' is a paired client following along; the server's own window still gets the run.
      if (params.until === 'settled') {
        launch.markAnsweredFor(caller)
      } else {
        launch.markAnswered()
      }
      if (!answer) {
        return { continuedSessionIds: [...continued] }
      }
      // Shaped as restartContinue's answer, so a window closes its run of these chats the same way.
      await ensureStructuredHostInstalled(ctx)
      const host = requireStructuredHost(ctx)
      const audience = structuredAgentsReadBy(ctx, host.reads.knownAgentIds())
      return {
        continuedSessionIds: [...continued],
        continued: answer.continued,
        ...(answer.skipped
          ? ({ skipped: answer.skipped } satisfies AddedReplyField<
              RpcResultByMethod['agentSession.restartLaunchSettled'],
              'skipped'
            >)
          : {}),
        sessions: await listRestartOffers(
          ctx.runtime.parts.recovery.terminalWorkerRestartOffers,
          host,
          audience
        ),
        failed: await host.restartResume.listFailures(audience)
      }
    }
  }),
  defineMethod({
    // Continue the exact interrupted turn, separate from restart offers; clients negotiate its capability and name a readable chat.
    name: 'agentSession.continueInterrupted',
    permission: 'workspace',
    share: 'not-shared',
    // Continue a turn Orca's own stop cut off; phones gate on agent-session.continue-interrupted.phone.v1.
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: ContinueInterruptedParams,
    handler: async (
      params,
      ctx
    ): Promise<RpcResultByMethod['agentSession.continueInterrupted']> => {
      await ensureStructuredHostInstalled(ctx)
      const host = requireStructuredSessionHost(ctx, params.sessionId)
      return host.restartResume.continueInterrupted(params.sessionId, params.turnItemId)
    }
  }),
  defineMethod({
    // Keep published legacy reattach-only RPC answering no resume: agents now start only for work, and removal would break old clients.
    name: 'agentSession.restartResume',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: RestartResumeParams,
    handler: async (_params, ctx) => {
      await ensureStructuredHostInstalled(ctx)
      requireStructuredHost(ctx)
      return { results: [] }
    }
  })
]
