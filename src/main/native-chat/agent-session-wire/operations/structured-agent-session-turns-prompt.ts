import { stat } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import { windowsFsPath } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { parseAgentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_SESSION_QUESTION_ANSWER_MAX_BYTES,
  agentSessionPromptQuestions,
  agentSessionProviderQuestionAnswers,
  foldAgentSessionPickIntoNote,
  isValidAgentSessionQuestionAnswers,
  legacyAgentSessionQuestionAnswers,
  legacyAgentSessionSelectedOptionId,
  type AgentSessionPromptResponse,
  type AgentSessionQuestionAnswer
} from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import type {
  AgentJournalApprovalItem,
  AgentJournalQuestionItem,
  AgentJournalResolution
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { refuse } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionPromptResult } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionRefusalReason } from '../../../../shared/agent-session/failures/agent-session-refusal-details'
import '../providers/structured-agent-session-adapter'
import { isAgentSessionAttachmentExpiredError } from '../../agent-session-attachments/agent-session-attachment-claims'
import {
  AgentSessionPromptAnswerRejectedError,
  AgentSessionPromptUnavailableError
} from '../providers/structured-agent-session-adapter-errors'
import type { CommandReceiptResult } from '../../agent-session-journal/writing/command-receipt-schema'
import { settledPrompt, validatePendingPrompt } from './structured-agent-session-prompt-state'
import {
  readContextStructuredAgentSessionWork,
  readContextStructuredAgentSessionTurnScope
} from '../observations/structured-agent-session-read-work'
import type { AgentSessionTurnContext, TurnOutcome } from './structured-agent-session-turns'

export type AgentSessionPromptRequest = {
  itemId: string
  expectedRevision: number
  kind: 'approval' | 'question'
  /** Legacy clients pack question answers into optionId. */
  optionId?: string
  answers?: AgentSessionQuestionAnswer[]
  feedback?: string
}

function invalid(
  reason: AgentSessionRefusalReason<'agent_session_operation_invalid'>,
  message: string
): TurnOutcome<never> {
  return { ok: false, refusal: refuse('agent_session_operation_invalid', { reason }, message) }
}

/** `response` is what the provider gets; `answers` is what the journal keeps, files and all. */
function readPromptChoice(
  prompt: AgentJournalApprovalItem | AgentJournalQuestionItem,
  input: AgentSessionPromptRequest
): {
  response: AgentSessionPromptResponse
  selectedOptionId: string
  answers?: AgentSessionQuestionAnswer[]
} | null {
  if (prompt.kind === 'approval') {
    const { optionId, feedback } = input
    const option = prompt.options.find((entry) => entry.id === optionId)
    // Words go only with the decline of an approval whose agent takes them.
    const takesWords =
      feedback === undefined ||
      (prompt.declineFeedback && option?.intent === 'reject_once' && feedback.trim())
    return optionId !== undefined && option && takesWords
      ? { response: { kind: 'option', optionId, feedback }, selectedOptionId: optionId }
      : null
  }
  const answers =
    input.answers ??
    (input.optionId === undefined
      ? null
      : legacyAgentSessionQuestionAnswers(prompt, input.optionId))
  const questions = agentSessionPromptQuestions(prompt)
  if (!answers || !isValidAgentSessionQuestionAnswers(questions, answers)) {
    return null
  }
  const delivered = agentSessionProviderQuestionAnswers(questions, answers)
  // A grouped answer packs whole (paths included); a lone question packs its delivered text.
  const selectedOptionId = legacyAgentSessionSelectedOptionId(
    prompt,
    prompt.questions ? answers : delivered
  )
  return selectedOptionId === null
    ? null
    : { response: { kind: 'answers', answers: delivered }, selectedOptionId, answers }
}

async function missingAttachments(
  answers: readonly AgentSessionQuestionAnswer[] | undefined
): Promise<string[]> {
  const paths = [...new Set(answers?.flatMap((answer) => answer.attachments ?? []))]
  const found = await Promise.all(
    paths.map(
      async (path) =>
        isAbsolute(path) && (await stat(windowsFsPath(path)).catch(() => null))?.isFile()
    )
  )
  return paths.filter((_, index) => !found[index])
}

async function resolvedWithSameChoice(
  ctx: AgentSessionTurnContext,
  input: AgentSessionPromptRequest
): Promise<AgentSessionPromptResult | null> {
  const settled = await settledPrompt(ctx, input.itemId)
  if (settled?.prompt.kind !== input.kind || settled.prompt.resolution.state !== 'resolved') {
    return null
  }
  const { item, prompt } = settled
  const choice = readPromptChoice(prompt, input)
  // The packed id can match while the files differ; a retry carries the same files.
  const files = (answers?: AgentSessionQuestionAnswer[]) =>
    JSON.stringify(answers?.flatMap((answer) => answer.attachments ?? []) ?? [])
  // A lone question's packed id holds the pick but not the note beside it.
  const notes = (answers?: AgentSessionQuestionAnswer[]) =>
    JSON.stringify(answers?.map((answer) => answer.other?.trim() || null) ?? [])
  // Rows saved before `answers` hold only the packed id.
  const saved =
    prompt.resolution.answers ??
    (prompt.kind === 'question' && prompt.resolution.selectedOptionId !== null
      ? (legacyAgentSessionQuestionAnswers(prompt, prompt.resolution.selectedOptionId) ?? undefined)
      : undefined)
  // A retry may send a pick and its note apart or folded into one, as its host probe answered.
  const folded = (asked: AgentJournalQuestionItem, answers: AgentSessionQuestionAnswer[]) =>
    JSON.stringify(
      foldAgentSessionPickIntoNote(agentSessionPromptQuestions(asked), answers).map(
        ({ questionId, optionIds, other, attachments }) => [
          questionId,
          optionIds,
          other?.trim() || null,
          attachments ?? []
        ]
      )
    )
  const sameChoice =
    (choice?.selectedOptionId === prompt.resolution.selectedOptionId &&
      files(choice.answers) === files(saved) &&
      notes(choice.answers) === notes(saved)) ||
    (prompt.kind === 'question' &&
      choice?.answers &&
      saved &&
      folded(prompt, choice.answers) === folded(prompt, saved))
  // Another person's different words on the same decline never reached the agent.
  return sameChoice && input.feedback === prompt.resolution.feedback
    ? { itemId: item.itemId, revision: item.revision, resolution: prompt.resolution }
    : null
}

export async function performPrompt(
  ctx: AgentSessionTurnContext,
  input: AgentSessionPromptRequest
): Promise<TurnOutcome<AgentSessionPromptResult>> {
  const validated = await validatePendingPrompt(ctx, input)
  if (!validated.ok) {
    // A retry after a lost reply has a new operation ID; resolved prompt state proves acceptance.
    const held = await resolvedWithSameChoice(ctx, input)
    return held ? { ok: true, value: held } : validated
  }
  const { prompt } = validated
  const work = await readContextStructuredAgentSessionWork(ctx, {
    kind: 'item',
    itemId: input.itemId
  })
  if (!work.current) {
    // Never deliver an old agent’s prompt answer to its replacement.
    return invalid(
      'promptOwnerEnded',
      `Item ${input.itemId} was raised by an agent that has ended.`
    )
  }
  const choice = readPromptChoice(prompt, input)
  if (!choice) {
    return invalid(
      'optionRejected',
      input.optionId !== undefined
        ? `Option ${input.optionId} is not offered by item ${input.itemId}.`
        : `The answers do not match the questions on item ${input.itemId}.`
    )
  }
  const { response } = choice
  // File lines can push a typed answer past what a provider's reply holds.
  if (
    choice.answers?.some((answer) => answer.attachments?.length) &&
    response.kind === 'answers' &&
    response.answers.some(
      ({ other }) =>
        other !== undefined &&
        Buffer.byteLength(other, 'utf8') > AGENT_SESSION_QUESTION_ANSWER_MAX_BYTES
    )
  ) {
    return invalid('optionRejected', 'The answer is too long with its files. Shorten it.')
  }
  const missing = await missingAttachments(choice.answers)
  if (missing.length > 0) {
    return invalid(
      'attachmentExpired',
      `${missing.map((path) => basename(path)).join(', ')} is no longer on the host. Attach it again.`
    )
  }
  const identity = parseAgentJournalItemKey(input.itemId)
  if (!identity) {
    return invalid('requestMalformed', `Item id ${input.itemId} is not a well-formed item key.`)
  }

  const resolution: AgentJournalResolution = {
    state: 'resolved',
    selectedOptionId: choice.selectedOptionId,
    ...(choice.answers ? { answers: choice.answers } : {}),
    ...(response.kind === 'option' && response.feedback ? { feedback: response.feedback } : {}),
    resolvedBy: ctx.resolvedBy,
    resolvedAt: ctx.now()
  }
  const committed: { item?: Awaited<ReturnType<typeof ctx.journal.appendItem>> } = {}
  const handedOff: string[] = []
  try {
    await ctx.adapter.answerPrompt({
      sessionId: ctx.sessionId,
      itemId: input.itemId,
      kind: input.kind,
      response,
      fence: ctx.fence,
      handedOff: (itemIds) => handedOff.push(...itemIds),
      commit: async () => {
        committed.item = await ctx.journal.mutatePrompt(
          {
            itemId: input.itemId,
            expectedRevision: input.expectedRevision,
            kind: input.kind,
            resolution,
            options: {
              fence: ctx.fence,
              turnScope: await readContextStructuredAgentSessionTurnScope(ctx)
            }
          },
          // Commit answer identity before telling the provider.
          ctx.operationReceipt
        )
      }
    })
  } catch (error) {
    if (!committed.item && error instanceof AgentSessionPromptUnavailableError) {
      return invalid('promptGone', error.message)
    }
    if (!committed.item && error instanceof AgentSessionPromptAnswerRejectedError) {
      return invalid('optionRejected', error.message)
    }
    if (!committed.item && isAgentSessionAttachmentExpiredError(error)) {
      return {
        ok: false,
        refusal: refuse(
          'agent_session_operation_invalid',
          { reason: 'attachmentExpired', expiredAttachments: error.expired },
          'A file attached to this answer is no longer stored on the host. Attach it again.'
        )
      }
    }
    if (!committed.item) {
      throw error
    }
    await ctx.journal.appendItem(
      { provider: 'orca', clientMessageId: `${input.itemId}#delivery` },
      {
        kind: 'status',
        ...agentSessionFailureWords(agentSessionFailureFact('answerUnconfirmed'), {
          surface: 'row'
        })
      },
      { fence: ctx.fence, turnScope: await readContextStructuredAgentSessionTurnScope(ctx) }
    )
  }
  const appended = committed.item
  if (!appended) {
    throw new Error(`Provider adapter did not commit prompt ${input.itemId}.`)
  }
  // Only answers the provider took are marked; a Codex answer held for its request's other
  // questions is marked with the last of them. The answer is already saved and handed off, so a
  // failed mark only leaves its delivery unknown; it must not fail the answer.
  if (input.kind === 'question' && handedOff.length > 0) {
    try {
      await ctx.journal.markPromptsDelivered({
        delivered: handedOff,
        options: {
          fence: ctx.fence,
          turnScope: await readContextStructuredAgentSessionTurnScope(ctx)
        }
      })
    } catch (error) {
      ctx.logger.warn('marking answers delivered failed', {
        scope: 'prompt-delivered-mark',
        sessionId: ctx.sessionId,
        itemIds: handedOff,
        error
      })
    }
  }
  return {
    ok: true,
    value: { itemId: appended.itemId, revision: appended.revision, resolution }
  }
}

export function acceptedPromptAnswer(
  receipt: CommandReceiptResult | undefined
): AgentSessionPromptResult | null {
  return receipt?.kind === 'prompt-answer'
    ? { itemId: receipt.itemId, revision: receipt.revision, resolution: receipt.resolution }
    : null
}
