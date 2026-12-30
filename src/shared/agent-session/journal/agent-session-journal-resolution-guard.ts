import { isRecord } from '../../validation/record'
import type { AgentJournalResolution } from './agent-session-journal-types'

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isResolutionAnswer(value: unknown): boolean {
  if (!isRecord(value)) {
    return false
  }
  return (
    typeof value.questionId === 'string' &&
    isStringArray(value.optionIds) &&
    (value.other === undefined || typeof value.other === 'string') &&
    (value.attachments === undefined || isStringArray(value.attachments))
  )
}

function isResolvedByDevice(value: unknown): boolean {
  if (!isRecord(value)) {
    return false
  }
  if (value.kind === 'current') {
    return true
  }
  return value.kind === 'named' && typeof value.name === 'string'
}

/** Dependency-free guard matching `AgentJournalResolutionSchema`, keeping `zod` out of the terminal daemon. */
export function isAgentJournalResolution(value: unknown): value is AgentJournalResolution {
  if (!isRecord(value)) {
    return false
  }
  return (
    typeof value.state === 'string' &&
    value.state.length >= 1 &&
    (value.selectedOptionId === null || typeof value.selectedOptionId === 'string') &&
    (value.answers === undefined ||
      (Array.isArray(value.answers) && value.answers.every(isResolutionAnswer))) &&
    (value.feedback === undefined || typeof value.feedback === 'string') &&
    (value.resolvedBy === null || typeof value.resolvedBy === 'string') &&
    (value.resolvedByDevice === undefined || isResolvedByDevice(value.resolvedByDevice)) &&
    (value.resolvedAt === null ||
      (typeof value.resolvedAt === 'number' && Number.isFinite(value.resolvedAt))) &&
    (value.cancelCause === undefined ||
      (typeof value.cancelCause === 'string' && value.cancelCause.length >= 1)) &&
    (value.delivered === undefined || typeof value.delivered === 'boolean')
  )
}
