// What rides ahead of a person's words, once: the host's turn context, then unread automation results.
// Ahead of all that, what this message alone needs said, on every send of a person's message.

import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalSubmission,
  type OutgoingAgentMessage
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionSendCarriesStoppedHistory,
  agentSessionSendDeliversStoppedHistory,
  isPromptCommand,
  messageWords
} from '../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type { AgentSessionHandoverContext } from './host/structured-agent-session-host-types'
import type { StructuredAgentSessionTurnContextPlan } from './structured-agent-session-turn-context'
import { agentSessionInstructionsContext } from '../../runtime/agent-session/records/agent-session-instructions-receipt'
import type { BoundedMap } from '../../../shared/collections/bounded-map'
import type { AutomationResultNote } from '../../../shared/bots/automations/bot-automation-result-note'
import {
  automationResultsRideAlong,
  carriedAutomationResults,
  markAutomationResultsRead,
  sendCarriesRideAlong,
  withRideAlong
} from './structured-agent-session-automation-results'
import { workerMailLine } from './structured-worker-mail-line'
import {
  markReplacementCaughtUp,
  readReplacementCatchUp,
  owedHistoryCatchUp
} from './structured-agent-session-replacement-catch-up'
import { usageLimitedWorkflowNotes } from './recovery/structured-agent-session-usage-limit-workflows'

type StructuredAgentSessionRideAlong = {
  markRead: (fence: number) => Promise<void>
  /** Reads what rides with this message. A fresh agent started for this send reads the host's
   *  context again, so it never gets what its start already gave it. */
  claim: (fence: number, turnScope: AgentJournalTurnScope, personal?: boolean) => Promise<void>
  /** Reads and writes any owed replacement history outside the chat's serialized queue. */
  prepareCatchUp: (signal?: AbortSignal) => Promise<void>
  /** `sent` with what rides along, behind any provider `handoff` context. */
  outgoing: (sent: AgentJournalMessageItem, handoff?: string | null) => OutgoingAgentMessage
  /** The agent took the turn: the host's context is given, and its row is written. */
  taken: (fence: number) => Promise<void>
  uncertain: () => Promise<void>
}

type RideAlongJournal =
  | AgentSessionHandoverContext['journal']
  | (Pick<AgentSessionHandoverContext['journal'], 'appendItem'> & {
      reads: Pick<
        AgentSessionHandoverContext['journal']['reads'],
        'automationResultNotes' | 'usageLimitedWorkflows'
      >
    })

// Synchronous to the pending write: a yield before it lets the loop hand over a settled send again.
export function structuredAgentSessionRideAlong(
  ctx: Pick<AgentSessionHandoverContext, 'sessionId' | 'turnContext'> &
    Partial<Pick<AgentSessionHandoverContext, 'record' | 'recordRanOptions'>> & {
      journal: RideAlongJournal
      catchUpFailures?: BoundedMap<string, number>
    },
  submission: AgentJournalSubmission,
  body: AgentJournalMessageItem
): StructuredAgentSessionRideAlong {
  // Every message that starts a turn names it, attachments or not; the plan rides only on some.
  const readPlan = (scope: AgentJournalTurnScope, personal: boolean) => {
    const turn = [held, submission.clientMessageId, context ?? undefined] as const
    if (scope.kind === 'thread') {
      ctx.turnContext?.handedOver?.(ctx.sessionId, body)
    }
    if (!ctx.turnContext || scope.kind !== 'thread') {
      return Promise.resolve(null)
    }
    carried = sendCarriesRideAlong(scope, personal, body)
    if (carried) {
      return ctx.turnContext.plan(ctx.sessionId, body, ...turn)
    }
    // A command must open the prompt; the update waits for the next turn it can go ahead of.
    return isPromptCommand(body)
      ? Promise.resolve(null)
      : (ctx.turnContext.launchUpdate?.(ctx.sessionId, body, ...turn) ?? Promise.resolve(null))
  }
  // Whether the whole ride-along goes with this send; otherwise only the host's context update
  // (`launchUpdate`), kept apart from the message's own blocks.
  let carried = false
  let plan: Awaited<ReturnType<typeof readPlan>> = null
  let results: AutomationResultNote[] = []
  let mentions: string | null = null
  let writer: { text: string; given: () => void } | null = null
  let mailRule: { text: string; given: () => void } | null = null
  let limitedWorkflows: string[] = []
  /** The provider context the plan was read against; its receipt lands only in that one. */
  let context: string | null = null
  let held: string | null | undefined
  let compactionGen = 0
  let replacementTarget:
    | { linkId: string; beforeFence: number; wslDistro: string | null; announce?: string }
    | undefined
  let replacementPreparedLinkId: string | undefined
  let catchUp: Awaited<ReturnType<typeof readReplacementCatchUp>> = null
  return {
    claim: async (fence, scope, personal = submission.source?.kind === 'user') => {
      const record = ctx.record?.()
      const link = owedHistoryCatchUp(record)
      if (
        record &&
        link &&
        scope.kind === 'thread' &&
        sendDeliversReplacementCatchUp(record, submission, body)
      ) {
        replacementTarget = {
          linkId: link.linkId,
          beforeFence: link.beforeFence ?? fence + 1,
          announce: link.announce,
          wslDistro: record.location.wslDistro
        }
      } else {
        replacementTarget = undefined
        replacementPreparedLinkId = undefined
        catchUp = null
      }
      context = record ? agentSessionInstructionsContext(record) : null
      held = record ? (record.instructionsKey ?? null) : undefined
      compactionGen = ctx.turnContext?.compactionGeneration?.(ctx.sessionId) ?? 0
      const [read, named, limited, written] = await Promise.all([
        readPlan(scope, personal),
        agentSessionSendDeliversStoppedHistory(personal, body)
          ? ctx.turnContext?.mentions?.(ctx.sessionId, body).catch(() => null)
          : null,
        // Only a note: a failed read never holds the continue back.
        record?.provider === 'claude'
          ? usageLimitedWorkflowNotes(ctx.journal.reads, body).catch(() => [])
          : [],
        ctx.turnContext
          ?.writerLine?.(ctx.sessionId, body, scope.kind !== 'thread')
          .catch((error: unknown) => {
            console.warn('[bots] could not read who wrote a message', error)
            return null
          })
      ])
      plan = await guardSharedLessonsPlan(
        read,
        ctx.record?.() ?? record,
        context,
        ctx.recordRanOptions?.instructions
      )
      mentions = named ?? null
      writer = isPromptCommand(body) ? null : (written ?? null)
      mailRule =
        ctx.turnContext?.mailRule?.(ctx.sessionId, body, {
          agent: record?.provider,
          context: context ?? ''
        }) ?? null
      limitedWorkflows = limited
      results = await carriedAutomationResults(ctx.journal, scope, submission, personal, body)
    },
    markRead: (fence) =>
      markAutomationResultsRead(ctx.journal, results, submission.clientMessageId, fence),
    prepareCatchUp: async (signal) => {
      if (!replacementTarget || signal?.aborted || !('retainedHandoffs' in ctx.journal)) {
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
          announce: target.announce,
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
    outgoing: (sent, handoff) => {
      const source =
        body.origin === 'automation-run'
          ? '[Orca sent this automation run. No person sent a new message.]'
          : body.memorySource && !body.origin && !body.from
            ? '[Orca sent this background update. No person sent a new message.]'
            : null
      const ahead = [
        handoff,
        catchUp?.text,
        mentions,
        writer?.text,
        mailRule?.text,
        ...limitedWorkflows,
        source && !isPromptCommand(body) ? source : null
      ].filter((part): part is string => !!part)
      const compose = (
        words: AgentJournalMessageItem,
        text = plan?.text
      ): AgentJournalMessageItem => {
        const parts = [...ahead, ...(text ? [text] : []), ...automationResultsRideAlong(results)]
        return !carried && text
          ? // One context block ahead of the words: merging them would glue it on with a single `\n`.
            { ...words, blocks: [{ type: 'text', text: parts.join('\n\n') }, ...words.blocks] }
          : prepend(words, parts)
      }
      // A plan may only vouch for what the launch gave, with nothing to say.
      const message = compose(sent)
      const line = ctx.record?.()?.provider === 'codex' ? workerMailLine(ctx.sessionId, sent) : null
      const standing = plan?.standing
      if (!line && !standing) {
        // Unchanged, it must stay the same object: `dispatchedBody` keeps its quoted spans by that.
        return message
      }
      return {
        ...message,
        ...(line
          ? { beside: { blocks: compose(line.words, standing?.rest).blocks, mail: line.mail } }
          : {}),
        ...(standing
          ? {
              standing: {
                text: standing.text,
                rules: standing.rules,
                blocks: compose(sent, standing.rest).blocks
              }
            }
          : {})
      }
    },
    uncertain: async () => {
      const keys = plan?.uncertain?.()
      if (keys && context !== null) {
        await ctx.recordRanOptions?.instructions?.(undefined, context, keys)
      }
    },
    taken: async (fence) => {
      // The turn reached the agent even if the host couldn't record it.
      const unrecorded = (error: unknown): never => {
        plan?.uncertain?.()
        throw error
      }
      if (catchUp) {
        await markReplacementCaughtUp(
          ctx.journal,
          catchUp,
          submission.clientMessageId,
          fence,
          ctx.catchUpFailures
        ).catch(unrecorded)
      }
      const writeReceipt = ctx.recordRanOptions?.instructions
      const compacted =
        (ctx.turnContext?.compactionGeneration?.(ctx.sessionId) ?? 0) !== compactionGen
      if (!compacted) {
        writer?.given()
        mailRule?.given()
      }
      if (!plan) {
        return
      }
      const key = compacted ? undefined : plan.instructionsKey
      const botContextKeys = compacted
        ? plan.botContextKeys?.sharedLessons !== undefined
          ? { sharedLessons: '?' }
          : undefined
        : plan.botContextKeys
      // At least once: a crash before this write sends them again, which is harmless.
      const instructionsRecorded =
        (key !== undefined || botContextKeys !== undefined) && context !== null && writeReceipt
          ? await writeReceipt(key, context, botContextKeys).catch(unrecorded)
          : false
      plan.given({ instructionsRecorded })
      if (!plan.note) {
        return
      }
      await ctx.journal.appendItem(
        {
          provider: 'orca',
          clientMessageId: plan.noteId ?? `turn-context:${submission.clientMessageId}`
        },
        plan.note,
        { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
  }
}

/** Persist unknown lesson evidence before delivering a catalog so a failed post-send receipt survives restart. */
async function guardSharedLessonsPlan(
  plan: StructuredAgentSessionTurnContextPlan | null,
  record: AgentSessionRecord | null | undefined,
  context: string | null,
  writeReceipt: NonNullable<AgentSessionHandoverContext['recordRanOptions']>['instructions']
): Promise<StructuredAgentSessionTurnContextPlan | null> {
  if (
    !plan?.withoutSharedLessons ||
    record?.botContextKeys?.sharedLessons === '?' ||
    !writeReceipt
  ) {
    return plan
  }
  const marked =
    context !== null &&
    (await writeReceipt(undefined, context, { sharedLessons: '?' }).catch(() => false))
  return marked ? plan : plan.withoutSharedLessons()
}

/** agy runs a slash command anywhere in a prompt; a bare `/compact` has no words to answer. */
function slashWordsTakeCatchUp(
  { provider }: Pick<AgentSessionRecord, 'provider'>,
  body: AgentJournalMessageItem
): boolean {
  return (
    provider === 'antigravity' &&
    body.command === undefined &&
    body.sentAs === undefined &&
    messageWords(body).trim() !== '/compact'
  )
}

function sendDeliversReplacementCatchUp(
  record: Pick<AgentSessionRecord, 'provider' | 'sessionId'>,
  submission: AgentJournalSubmission,
  body: AgentJournalMessageItem
): boolean {
  if (isPromptCommand(body) && !slashWordsTakeCatchUp(record, body)) {
    return false
  }
  return (
    body.role === 'user' &&
    (body.from !== undefined ||
      submission.origin === 'host' ||
      (submission.origin === undefined &&
        submission.source === undefined &&
        isBotGroupMemberSession(record.sessionId)) ||
      submission.source?.kind === 'user' ||
      submission.queuedMessageId !== undefined)
  )
}

function prepend(body: AgentJournalMessageItem, parts: readonly string[]): AgentJournalMessageItem {
  if (parts.length === 0) {
    return body
  }
  return agentSessionSendCarriesStoppedHistory(body)
    ? withRideAlong(body, parts)
    : {
        ...body,
        blocks: [...parts.map((text) => ({ type: 'text' as const, text })), ...body.blocks]
      }
}
