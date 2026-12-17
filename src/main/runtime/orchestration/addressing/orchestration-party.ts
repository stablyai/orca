import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  parseOrcaSessionAddress,
  type OrcaSessionId
} from '../../../../shared/agent-session/identity/orca-session-address'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as CODES } from '../../../../shared/orchestration/orchestration-session-caller-codes'
import {
  isRecordedStructuredWorkerSession,
  resolveStructuredWorkerIdentity,
  resolveStructuredWorkerIdentityForRoot
} from '../terminal-authority/structured-sessions/structured-worker-authority'
import type { StructuredWorkerIdentity } from '../terminal-authority/structured-sessions/structured-worker-identity'
import { canonicalOrcaSessionId } from './session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { SessionPartyReader } from './session-party-reader'
import { mailboxAddressOf } from './orchestration-caller-identity'
import type { OrchestrationPartyIdentity as OrchestrationParty } from '../../../../shared/orchestration/mailbox/orchestration-party-identity'
import { OrchestrationError } from '../orchestration-error'
import {
  isAutomationCoordinatorAddress,
  isMalformedAutomationCoordinatorAddress
} from '../../../../shared/orchestration/automation-coordinator'
import { replaceWrappedDispatchCapabilities } from '../terminal-authority/views/worker-terminal-redaction'

/** A party named by an Orca session id: a structured worker, or a chat. */
export type OrchestrationSessionParty = OrchestrationParty &
  Readonly<{ orcaSessionId: OrcaSessionId }>

const NO_EFFECTS = { effectsApplied: false } as const

/** The party an Orca session id names. Throws when it is a worker this host lost the identity of. */
export function resolveOrcaSessionParty(
  orcaSessionId: OrcaSessionId,
  db: SessionPartyReader | null | undefined,
  store?: Parameters<typeof canonicalOrcaSessionId>[1]
): OrchestrationSessionParty {
  const id = canonicalOrcaSessionId(orcaSessionId, store)
  const worker = resolveStructuredWorkerIdentityForRoot(id, db)
  const party = sessionPartyFromWorkerIdentity(
    id,
    worker,
    !worker && Boolean(db && isRecordedStructuredWorkerSession(id, db))
  )
  if (!party) {
    // Without its handle, one worker would split into two parties and bind as a chat.
    throw new OrchestrationError(
      CODES.notLive,
      `Agent session ${id} is a structured worker whose worker identity this host no longer has, so orchestration cannot address it. No effects were applied.`,
      NO_EFFECTS
    )
  }
  return party
}

/** Whether a session is a structured worker, even one that lost its identity; throws when that can't be read. */
export function isStructuredWorkerSession(
  orcaSessionId: OrcaSessionId,
  db: SessionPartyReader | null | undefined,
  store?: Parameters<typeof canonicalOrcaSessionId>[1]
): boolean {
  try {
    return resolveOrcaSessionParty(orcaSessionId, db, store).terminalHandle !== null
  } catch (error) {
    if (error instanceof OrchestrationError && error.code === CODES.notLive) {
      return true
    }
    throw error
  }
}

export function sessionPartyFromWorkerIdentity(
  id: OrcaSessionId,
  worker: Pick<StructuredWorkerIdentity, 'handle' | 'paneKey'> | null,
  recordedWorker: boolean
): OrchestrationSessionParty | undefined {
  if (!worker && recordedWorker) {
    return undefined
  }
  const key = { terminalHandle: worker?.handle ?? null, orcaSessionId: id }
  return {
    ...key,
    address: mailboxAddressOf(key) ?? formatOrcaSessionAddress(id),
    paneKey: worker?.paneKey ?? null
  }
}

/** The party an address names; a PTY handle is itself and costs no lookup. */
export function resolveOrchestrationParty(
  address: string,
  db: OrchestrationDb | null | undefined
): OrchestrationParty {
  const orcaSessionId = parseOrcaSessionAddress(address)
  if (orcaSessionId) {
    return resolveOrcaSessionParty(orcaSessionId, db)
  }
  const worker = resolveStructuredWorkerIdentity(address, db)
  return {
    address,
    terminalHandle: address,
    paneKey: worker?.paneKey ?? null,
    orcaSessionId:
      worker && isOrcaSessionId(worker.sessionId) ? canonicalOrcaSessionId(worker.sessionId) : null
  }
}

/** How a preamble names a party: a session by its Orca session ID (its `/clear` root), else its handle. */
export function orcaSessionIdOrHandle(
  address: string,
  db: OrchestrationDb | null | undefined
): string {
  const { orcaSessionId } = resolveOrchestrationParty(address, db)
  return orcaSessionId === null ? address : formatOrcaSessionAddress(orcaSessionId)
}

/** A caller named by a param: naming a chat's address proves nothing, unlike its own session id. */
export function resolveDeclaredCallerParty(
  address: string,
  db: OrchestrationDb | null | undefined
): OrchestrationParty {
  if (isMalformedAutomationCoordinatorAddress(address)) {
    throw new OrchestrationError(
      'invalid_argument',
      `${address} is not a valid automation caller: use automation:<id>, where <id> is 1-64 letters, digits, '.', '_' or '-' and starts with a letter. No effects were applied.`,
      NO_EFFECTS
    )
  }
  if (
    isAutomationCoordinatorAddress(address) &&
    replaceWrappedDispatchCapabilities(address).value !== address
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      `${address} is not a valid automation caller: its id must not contain a Dispatch capability token (dcap_ followed by 20 or more letters, digits, _ or -), which Orca masks in reports. No effects were applied.`,
      NO_EFFECTS
    )
  }
  const party = resolveOrchestrationParty(address, db)
  if (party.terminalHandle === null) {
    throw new OrchestrationError(
      CODES.chatNotDeclarable,
      `Agent session ${party.orcaSessionId} is a chat, and a chat is identified only by the Orca session ID its own environment sends, never by naming it. No effects were applied.`,
      NO_EFFECTS
    )
  }
  return party
}

/** Resolve terminals, workers and chats; chat assignments use the /clear root address for later reports. */
export function resolveDispatchAssigneeParty(
  address: string,
  db: OrchestrationDb | null | undefined
): OrchestrationParty {
  return resolveOrchestrationParty(address, db)
}
