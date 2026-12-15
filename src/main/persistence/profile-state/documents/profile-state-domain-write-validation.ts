import { PROFILE_STATE_DOCUMENT_VERSION } from '../database/profile-state-database-schema'
import { isProfileStateSplitDomain } from '../document-parts/profile-state-document-parts'
import './profile-state-documents'
import { hashProfileStatePayload as hashProfileStateJson } from './profile-state-document-validation'
import type { AutomationRunsWritePreparation } from '../automation-runs/profile-state-automation-runs-writer'
import type {
  ProfileStateDomainMutation,
  ProfileStateDomainTransaction
} from './profile-state-domain-writes'

export type PreparedProfileStateMutation = ProfileStateDomainMutation & {
  domainVersion: number
  payloadHash: string | null
  // Retain the checked history only for this write to avoid reparsing during normalization.
  automationRunsValue?: unknown
  /** Parsed payload of a split domain, so storing its parts does not parse it again. */
  splitDomainValue?: unknown
  automationRuns?: AutomationRunsWritePreparation
}

export function validateProfileStateDomainTransaction(
  transaction: ProfileStateDomainTransaction
): void {
  if (!Number.isSafeInteger(transaction.expectedRevision) || transaction.expectedRevision < 0) {
    throw new Error('Profile state expected revision is invalid')
  }
  if (
    !Array.isArray(transaction.replacements) ||
    (transaction.replacements.length === 0 &&
      transaction.automationRunsAfter === undefined &&
      transaction.automationRunsPatch === undefined &&
      !transaction.patches?.length)
  ) {
    throw new Error('Profile state domain transaction requires at least one replacement')
  }
  const domains = new Set<string>()
  for (const replacement of transaction.replacements) {
    validateProfileStateDomainMutation(replacement)
    if (domains.has(replacement.domain)) {
      throw new Error(`Profile state domain transaction repeats domain: ${replacement.domain}`)
    }
    domains.add(replacement.domain)
  }
  if (
    transaction.automationRunsAfter !== undefined &&
    transaction.automationRunsPatch !== undefined
  ) {
    throw new Error('Profile state transaction cannot combine automationRuns delta and patch')
  }
  if (
    (transaction.automationRunsAfter !== undefined ||
      transaction.automationRunsPatch !== undefined) &&
    domains.has('automationRuns')
  ) {
    throw new Error('Profile state automationRuns delta repeats domain: automationRuns')
  }
}

/** `parsed` is the payload's value when the caller built the payload from it. */
export function prepareProfileStateDomainMutation(
  replacement: ProfileStateDomainMutation,
  parsed?: { value: unknown }
): PreparedProfileStateMutation {
  const payloadHash =
    replacement.payload === null ? null : hashProfileStateJson(replacement.payload)
  let value = parsed?.value
  if (replacement.payload !== null && !parsed) {
    try {
      value = JSON.parse(replacement.payload)
    } catch {
      throw new Error(`Profile state domain payload is invalid JSON: ${replacement.domain}`)
    }
  }
  return {
    domain: replacement.domain,
    payload: replacement.payload,
    now: replacement.now,
    domainVersion: replacement.domainVersion ?? PROFILE_STATE_DOCUMENT_VERSION,
    payloadHash,
    automationRunsValue: replacement.domain === 'automationRuns' ? value : undefined,
    splitDomainValue: isProfileStateSplitDomain(replacement.domain) ? value : undefined
  }
}

function validateProfileStateDomainMutation(replacement: ProfileStateDomainMutation): void {
  if (typeof replacement.domain !== 'string' || replacement.domain.length === 0) {
    throw new Error('Profile state domain name cannot be empty')
  }
  if (replacement.payload !== null && typeof replacement.payload !== 'string') {
    throw new Error(`Profile state domain payload is invalid: ${replacement.domain}`)
  }
  if (
    replacement.domainVersion !== undefined &&
    (!Number.isSafeInteger(replacement.domainVersion) || replacement.domainVersion < 1)
  ) {
    throw new Error('Profile state domain version is invalid')
  }
}
