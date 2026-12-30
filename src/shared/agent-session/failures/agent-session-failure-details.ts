// Readers for fact details that stand alone, apart from the fact's own shape.

import { isValidAppVersion } from '../../app-lifecycle/identity/app-version'
import { isPlainRecord } from '../../validation/plain-record'

/** Which of Orca's checks an image failed. A new one needs a sentence before it compiles. */
export const AGENT_SESSION_ATTACHMENT_PROBLEM_REASONS = [
  'empty',
  'tooLarge',
  'tooMany',
  'totalTooLarge',
  'unsupportedType',
  'notAFile',
  'noSource'
] as const
export type AgentSessionAttachmentProblemReason =
  (typeof AGENT_SESSION_ATTACHMENT_PROBLEM_REASONS)[number]

export type AgentSessionAttachmentProblem = {
  reason: AgentSessionAttachmentProblemReason
  /** The limit it broke: bytes for `tooLarge` and `totalTooLarge`, a count for `tooMany`. */
  limit?: number
}

export function readAttachmentProblem(value: unknown): AgentSessionAttachmentProblem | undefined {
  if (!isPlainRecord(value)) {
    return undefined
  }
  const reason = AGENT_SESSION_ATTACHMENT_PROBLEM_REASONS.find((known) => known === value.reason)
  if (!reason) {
    return undefined
  }
  const limit = value.limit
  return typeof limit === 'number' && Number.isFinite(limit) && limit > 0
    ? { reason, limit }
    : { reason }
}

const AGENT_UPDATE_MAX_LENGTH = 64

/** A release the agent must reach: a bounded version, never free text. */
function readAgentUpdate(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= AGENT_UPDATE_MAX_LENGTH && isValidAppVersion(value)
  )
}

export type AgentSessionAgentSwitchFailureCause = 'unavailable' | 'noAccount' | 'approvals'

export type AgentSessionAgentSwitchFailure = {
  toAgent: string
  cause: AgentSessionAgentSwitchFailureCause
}

export function readAgentSwitchFailure(value: unknown): AgentSessionAgentSwitchFailure | undefined {
  if (!isPlainRecord(value) || typeof value.toAgent !== 'string' || !value.toAgent.trim()) {
    return undefined
  }
  if (value.cause !== 'unavailable' && value.cause !== 'noAccount' && value.cause !== 'approvals') {
    return undefined
  }
  return { toAgent: value.toAgent.trim(), cause: value.cause }
}

/** A model the running Claude Code or Codex was too old for. */
export type AgentSessionCliTooOld = {
  /** The model's display name. */
  model: string
  /** Whose CLI to update; absent for Orca's own copy, or when whose it is isn't proven. */
  agent?: 'claude' | 'codex'
  /** The first release that runs the model, when the agent named one. */
  minVersion?: string
  /** The release that refused, when the agent named no minimum: a later one is an update. */
  cliVersion?: string
}

function readCliTooOld(value: unknown): AgentSessionCliTooOld | undefined {
  if (!isPlainRecord(value) || typeof value.model !== 'string' || !value.model.trim()) {
    return undefined
  }
  const { agent, minVersion, cliVersion } = value
  return {
    model: value.model,
    ...(agent === 'claude' || agent === 'codex' ? { agent } : {}),
    ...(readAgentUpdate(minVersion) ? { minVersion } : {}),
    ...(readAgentUpdate(cliVersion) ? { cliVersion } : {})
  }
}

/** What a `modelUnavailable` fact adds to its kind. */
export function readModelFailureFields(value: {
  agentUpdate?: unknown
  modelConfirmedGone?: unknown
  cliTooOld?: unknown
}) {
  const cliTooOld = readCliTooOld(value.cliTooOld)
  return {
    ...(cliTooOld ? { cliTooOld } : {}),
    ...(readAgentUpdate(value.agentUpdate) ? { agentUpdate: value.agentUpdate } : {}),
    ...(value.modelConfirmedGone === true ? { modelConfirmedGone: true as const } : {})
  }
}
