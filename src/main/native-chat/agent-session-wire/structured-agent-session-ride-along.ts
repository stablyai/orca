// What rides ahead of a person's words, once: the host's turn context, then unread automation results.
// Ahead of all that, what this message alone needs said, on every send of a person's message.

import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionSendCarriesStoppedHistory,
  agentSessionSendDeliversStoppedHistory,
  isPromptCommand
} from '../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type { AgentSessionHandoverContext } from './host/structured-agent-session-host-types'
import {
  agentSessionHeldInstructionsKey,
  agentSessionInstructionsCompactionRoot,
  agentSessionInstructionsContext,
  type AgentSessionInstructionsClaim
} from '../../runtime/agent-session/records/agent-session-instructions-receipt'
import type { BoundedMap } from '../../../shared/collections/bounded-map'
import type { AutomationResultNote } from '../../../shared/bots/bot-automation-result-note'
import {
  automationResultsRideAlong,
  carriedAutomationResults,
  markAutomationResultsRead,
  sendCarriesRideAlong,
  withRideAlong
} from './structured-agent-session-automation-results'
import {
  markReplacementCaughtUp,
  readReplacementCatchUp,
  replacementOwingCatchUp
} from './structured-agent-session-replacement-catch-up'

export type StructuredAgentSessionRideAlong = {
  /** Claims what rides, after the pending write. A fresh agent started for this send reads the host's
   *  context again, so it never gets what its start already gave it. */
  claim: (fence: number, turnScope: AgentJournalTurnScope) => Promise<void>
  /** Reads and writes any owed replacement history outside the chat's serialized queue. */
  prepareCatchUp: (signal?: AbortSignal) => Promise<void>
  outgoing: (sent: AgentJournalMessageItem) => AgentJournalMessageItem
  /** The agent took the turn: the host's context is given, and its row is written. */
  taken: (fence: number) => Promise<void>
}

// Synchronous to the pending write: a yield before it lets the loop hand over a settled send again.
export function structuredAgentSessionRideAlong(
  ctx: Pick<AgentSessionHandoverContext, 'sessionId' | 'journal' | 'turnContext'> &
    Partial<Pick<AgentSessionHandoverContext, 'record' | 'recordRanOptions'>> & {
      catchUpFailures?: BoundedMap<string, number>
    },
  submission: AgentJournalSubmission,
  body: AgentJournalMessageItem
): StructuredAgentSessionRideAlong {
  // Every message that starts a turn names it, attachments or not; the plan rides only on some.
  const readPlan = (scope: AgentJournalTurnScope) => {
    if (scope.kind === 'thread') {
      ctx.turnContext?.handedOver?.(ctx.sessionId, body)
    }
    if (!ctx.turnContext || scope.kind !== 'thread') {
      return Promise.resolve(null)
    }
    carried = sendCarriesRideAlong(scope, submission, body)
    if (carried) {
      return ctx.turnContext.plan(ctx.sessionId, body, held, submission.clientMessageId)
    }
    // A command must open the prompt; the update waits for the next turn it can go ahead of.
    return isPromptCommand(body)
      ? Promise.resolve(null)
      : (ctx.turnContext.launchUpdate?.(ctx.sessionId, held) ?? Promise.resolve(null))
  }
  // Whether the whole ride-along goes with this send; otherwise only a launch update, kept apart from
  // the message's own blocks.
  let carried = false
  let plan: Awaited<ReturnType<typeof readPlan>> = null
  let results: AutomationResultNote[] = []
  let mentions: string | null = null
  /** The provider context the plan was read against; its receipt lands only in that one. */
  let instructionsClaim: AgentSessionInstructionsClaim | null = null
  let held: string | null | undefined
  let replacementTarget:
    | { linkId: string; beforeFence: number; wslDistro: string | null }
    | undefined
  let replacementPreparedLinkId: string | undefined
  let catchUp: Awaited<ReturnType<typeof readReplacementCatchUp>> = null
  return {
    claim: async (fence, scope) => {
      const record = ctx.record?.()
      const link = replacementOwingCatchUp(record)
      if (
        record &&
        link &&
        scope.kind === 'thread' &&
        sendDeliversReplacementCatchUp(submission, body)
      ) {
        replacementTarget = {
          linkId: link.linkId,
          beforeFence: link.mintedAtFence,
          wslDistro: record.location.wslDistro
        }
      } else {
        replacementTarget = undefined
        replacementPreparedLinkId = undefined
        catchUp = null
      }
      const root =
        record &&
        scope.kind === 'thread' &&
        !isPromptCommand(body) &&
        ctx.turnContext?.launchedInstructions?.(ctx.sessionId)
          ? agentSessionInstructionsCompactionRoot(record)
          : null
      const compaction = root ? await ctx.journal.reads.providerCompaction(root) : null
      instructionsClaim = record
        ? { context: agentSessionInstructionsContext(record), compaction }
        : null
      held = record ? agentSessionHeldInstructionsKey(record, compaction) : undefined
      const [read, named] = await Promise.all([
        readPlan(scope),
        agentSessionSendDeliversStoppedHistory(submission, body)
          ? ctx.turnContext?.mentions?.(ctx.sessionId, body).catch(() => null)
          : null
      ])
      plan = read
      mentions = named ?? null
      results = await carriedAutomationResults(ctx.journal, scope, submission, body)
      await markAutomationResultsRead(ctx.journal, results, submission.clientMessageId, fence)
    },
    prepareCatchUp: async (signal) => {
      if (!replacementTarget || signal?.aborted) {
        return
      }
      if (replacementPreparedLinkId === replacementTarget.linkId) {
        return
      }
      const target = replacementTarget
      const prepared = await readReplacementCatchUp(
        ctx.journal,
        {
          sessionId: ctx.sessionId,
          wslDistro: target.wslDistro,
          linkId: target.linkId,
          beforeFence: target.beforeFence,
          submissionId: submission.clientMessageId,
          signal
        },
        ctx.catchUpFailures
      )
      if (signal?.aborted) {
        return
      }
      replacementPreparedLinkId = target.linkId
      catchUp = prepared
    },
    outgoing: (sent) => {
      // A plan may only vouch for what the launch gave, with nothing to say.
      const text = plan?.text || null
      let own =
        carried || !text
          ? withRideAlong(sent, [...(text ? [text] : []), ...automationResultsRideAlong(results)])
          : { ...sent, blocks: [{ type: 'text' as const, text }, ...sent.blocks] }
      if (mentions) {
        own = prepend(own, mentions)
      }
      return catchUp?.text ? prepend(own, catchUp.text) : own
    },
    taken: async (fence) => {
      if (catchUp) {
        await markReplacementCaughtUp(
          ctx.journal,
          catchUp,
          submission.clientMessageId,
          fence,
          ctx.catchUpFailures
        )
      }
      const writeReceipt = ctx.recordRanOptions?.instructions
      if (!plan) {
        return
      }
      const { instructions } = plan
      // At least once: a crash before this write sends them again, which is harmless.
      const instructionsRecorded =
        instructions && instructionsClaim && writeReceipt
          ? await writeReceipt(instructions, instructionsClaim)
          : false
      plan.given({ instructionsRecorded })
      if (!plan.note) {
        return
      }
      await ctx.journal.appendItem(
        {
          provider: 'orca',
          clientMessageId: `turn-context:${submission.clientMessageId}`
        },
        plan.note,
        { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
  }
}

function sendDeliversReplacementCatchUp(
  submission: AgentJournalSubmission,
  body: AgentJournalMessageItem
): boolean {
  if (isPromptCommand(body)) {
    return false
  }
  return (
    body.role === 'user' &&
    (body.from !== undefined ||
      submission.origin === 'host' ||
      agentSessionSendDeliversStoppedHistory(submission, body))
  )
}

function prepend(body: AgentJournalMessageItem, text: string): AgentJournalMessageItem {
  return agentSessionSendCarriesStoppedHistory(body)
    ? withRideAlong(body, [text])
    : { ...body, blocks: [{ type: 'text', text }, ...body.blocks] }
}
