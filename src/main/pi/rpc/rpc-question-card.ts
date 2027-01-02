import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  agentSessionAttachedFilesText,
  type AgentSessionPromptResponse
} from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import { askOptionPreview } from '#shared/native-chat/input/questions/native-chat-ask-option-preview'
import type { AgentJournalQuestion } from '#shared/agent-session/journal/agent-session-journal-types'

/** Set on chat launches: an extension may put a question card in an input dialog's placeholder. */
export const PI_QUESTION_CARD_ENV = 'ORCA_PI_QUESTION_CARD'

const questionCardSchema = lazyZodSchema(() =>
  z.object({
    orcaQuestionCard: z.literal(1),
    questions: z
      .array(
        z
          .object({
            question: z.string().min(1),
            header: z.string().optional(),
            multiSelect: z.boolean().default(false),
            allowOther: z.boolean().default(true),
            options: z
              .array(
                z.object({
                  label: z.string().min(1),
                  description: z.string().optional(),
                  preview: z.string().optional()
                })
              )
              .max(64)
              .default([])
          })
          .refine((question) => question.allowOther || question.options.length > 0)
      )
      .min(1)
      .max(4)
  })
)

/** Null for an ordinary placeholder, which stays a plain text dialog. */
export function piRpcQuestionCard(placeholder: string | undefined): AgentJournalQuestion[] | null {
  if (!placeholder?.trimStart().startsWith('{')) {
    return null
  }
  let value: unknown
  try {
    value = JSON.parse(placeholder)
  } catch {
    return null
  }
  const parsed = questionCardSchema.safeParse(value)
  return parsed.success
    ? parsed.data.questions.map(({ allowOther, header, options, ...question }, index) => ({
        ...question,
        ...(header?.trim() ? { header } : {}),
        id: `q${index + 1}`,
        options: options.map(({ preview, ...option }, position) => ({
          id: `option-${position}`,
          ...option,
          // Like Claude, previews only go with single-select questions.
          ...(!question.multiSelect && askOptionPreview({ preview }) ? { preview } : {})
        })),
        ...(allowOther ? { freeTextQuestionId: `q${index + 1}` } : {})
      }))
    : null
}

/** The dialog value: per question, the picked option positions and any typed text. */
export function piRpcQuestionCardValue(
  questions: readonly AgentJournalQuestion[],
  response: AgentSessionPromptResponse
): string {
  const answers = response.kind === 'answers' ? (response.submitted ?? response.answers) : []
  return JSON.stringify({
    answers: questions.map((question) => {
      const answer = answers.find((entry) => entry.questionId === question.id)
      if (!answer) {
        throw new Error('Question card requires an answer to every question')
      }
      const other = [
        answer.other?.trim(),
        answer.attachments?.length && agentSessionAttachedFilesText(answer.attachments)
      ]
        .filter(Boolean)
        .join('\n\n')
      return {
        selected: question.options.flatMap((option, index) =>
          answer.optionIds.includes(option.id) ? [index] : []
        ),
        ...(other ? { other } : {})
      }
    })
  })
}
