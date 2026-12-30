// Pure mapping helpers translating MSP approvals and userInput questions to Orca journal shapes.

import type {
  AgentJournalPromptIntent,
  AgentJournalPromptOption,
  AgentJournalQuestion,
  AgentJournalQuestionItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  isAgentSessionQuestionAnswered,
  type AgentSessionQuestionAnswer
} from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import type {
  MspApprovalChoice,
  MspApprovalRequest,
  MspApprovalSubject,
  MspUserInputQuestion,
  MspUserInputRequest
} from './msp-protocol'

export const MSP_USER_INPUT_MAX_CHARS = 500

export const PENDING_PROMPT_RESOLUTION = {
  state: 'pending' as const,
  selectedOptionId: null,
  resolvedBy: null,
  resolvedAt: null
}

export function approvalOptionIntent(
  choice: MspApprovalChoice
): AgentJournalPromptIntent | undefined {
  switch (choice.decision) {
    case 'approved':
      return 'allow_once'
    case 'approvedForSession':
    case 'approvedPolicyAmendment':
      return 'allow_always'
    case 'denied':
    case 'abort':
      return 'reject_once'
    case 'deniedPolicyAmendment':
      return 'reject_always'
    default:
      return undefined
  }
}

export function formatApprovalTitle(request: MspApprovalRequest): string {
  const subject = request.subject
  if (subject?.kind === 'shell') {
    const stages = subject.stages ?? []
    const stageIdx = request.currentRequirementId.sourceIndex
    if (stages.length > 1) {
      const stage = stages[stageIdx]
      const stageCmd =
        stage?.command ?? stage?.argv?.join(' ') ?? stage?.summary ?? subject.command ?? 'shell'
      return `Stage ${stageIdx + 1} of ${stages.length}: ${stageCmd}`
    }
    return subject.command ?? subject.argv?.join(' ') ?? request.title ?? 'Run shell command'
  }
  if (subject?.toolName) {
    return subject.toolName
  }
  return request.title ?? 'Approve action'
}

export function formatApprovalDetail(subject: MspApprovalSubject | undefined): string | null {
  if (!subject) {
    return null
  }
  const parts: string[] = []
  if (subject.command) {
    parts.push(subject.command)
  } else if (subject.argv?.length) {
    parts.push(subject.argv.join(' '))
  }
  if (subject.path) {
    parts.push(subject.path)
  } else if (subject.paths?.length) {
    parts.push(subject.paths.join(', '))
  }
  if (subject.host) {
    const hostPort = subject.port ? `${subject.host}:${subject.port}` : subject.host
    parts.push(subject.protocol ? `${subject.protocol}://${hostPort}` : hostPort)
  }
  if (subject.target) {
    parts.push(subject.target)
  }
  if (subject.description && !parts.includes(subject.description)) {
    parts.push(subject.description)
  } else if (subject.summary && !parts.includes(subject.summary)) {
    parts.push(subject.summary)
  }
  return parts.length > 0 ? parts.join('\n') : null
}

function extractOptionPreview(
  preview: MspUserInputQuestion['options'][number]['preview']
): string | undefined {
  if (typeof preview === 'string') {
    return preview.trim() || undefined
  }
  const text = preview?.text ?? preview?.content ?? preview?.markdown
  return typeof text === 'string' && text.trim() ? text : undefined
}

export function buildMspQuestionBody(request: MspUserInputRequest): {
  questions: AgentJournalQuestion[]
  body: AgentJournalQuestionItem
} {
  const questions: AgentJournalQuestion[] = request.questions.map((q) => {
    const multiSelect = q.selection?.mode === 'multiple'
    const options: AgentJournalPromptOption[] = q.options.map((opt, idx) => {
      const preview = extractOptionPreview(opt.preview)
      return {
        id: `o${idx + 1}`,
        label: opt.label,
        ...(opt.description ? { description: opt.description } : {}),
        ...(preview ? { preview } : {})
      }
    })
    return {
      id: q.id,
      question: q.question,
      ...(q.header ? { header: q.header } : {}),
      multiSelect,
      options,
      // Muse always permits a freeText answer (<=500 chars) beside offered choices.
      freeTextQuestionId: q.id
    }
  })
  const first = questions.length === 1 && !questions[0]!.multiSelect ? questions[0]! : undefined
  const body: AgentJournalQuestionItem = {
    kind: 'question',
    question: first?.question ?? questions[0]?.question ?? 'Muse needs your input',
    options: first?.options ?? [],
    ...(first?.freeTextQuestionId ? { freeTextQuestionId: first.freeTextQuestionId } : {}),
    questions,
    resolution: PENDING_PROMPT_RESOLUTION
  }
  return { questions, body }
}

export function buildMspUserInputAnswers(
  rawQuestions: readonly MspUserInputQuestion[],
  questions: readonly AgentJournalQuestion[],
  answers: readonly AgentSessionQuestionAnswer[]
): Record<string, unknown>[] {
  const byId = new Map(answers.map((entry) => [entry.questionId, entry]))
  return rawQuestions.map((raw, idx) => {
    const question = questions[idx]!
    const answer = byId.get(question.id)
    if (!answer || !isAgentSessionQuestionAnswered(question, answer)) {
      throw new Error(`Missing answer for Muse question ${question.id}`)
    }
    const labels = answer.optionIds.flatMap((optId) => {
      const found = question.options.find((o) => o.id === optId)
      return found ? [found.label] : []
    })
    const otherText = answer.other?.trim()
    if (otherText && otherText.length > MSP_USER_INPUT_MAX_CHARS) {
      throw new Error(`Muse answer text must be at most ${MSP_USER_INPUT_MAX_CHARS} characters`)
    }
    if (question.multiSelect) {
      if (labels.length > 0) {
        const min = raw.selection?.minSelections ?? 1
        const max = raw.selection?.maxSelections ?? raw.options.length
        if (labels.length < min || labels.length > max) {
          throw new Error(
            `Select between ${min} and ${max} option(s) for "${raw.header ?? raw.question}"`
          )
        }
        return {
          questionId: raw.id,
          selectedLabels: labels,
          ...(otherText ? { note: otherText } : {})
        }
      }
      return { questionId: raw.id, freeText: otherText ?? '' }
    }
    if (labels.length === 1) {
      return {
        questionId: raw.id,
        selectedLabel: labels[0]!,
        ...(otherText ? { note: otherText } : {})
      }
    }
    return { questionId: raw.id, freeText: otherText ?? '' }
  })
}

export function pickDenyChoice(
  choices: readonly MspApprovalChoice[]
): MspApprovalChoice | undefined {
  return (
    choices.find((c) => c.decision === 'denied') ??
    choices.find((c) => c.decision === 'abort') ??
    choices.find((c) => c.decision === 'deniedPolicyAmendment') ??
    choices.at(-1)
  )
}
