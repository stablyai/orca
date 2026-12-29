import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import type { TerminalRecordsPart } from '../../../terminal/records/terminal-records-part'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../addressing/orchestration-caller-identity'
import type { OrchestrationCompatibilityCallerAuthority } from '../../terminal-authority/orchestration-compatibility-authority'
import { structuredWorkerProcessIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { isEquivalentPaneKey } from '../../db/pane-key-match'

type RemintRuntime = {
  parts: {
    records: Pick<
      TerminalRecordsPart,
      | 'getTerminalPaneKey'
      | 'getTerminalProcessIncarnation'
      | 'resolveTerminalHandleByProcessIncarnation'
    >
  }
}

export type RemintedWorkerReporter = {
  dispatchId: string
  handle: string
  paneKey: string
  processIncarnation: string
  /** The host the recorded process ran on; a re-read must find the same one. */
  hostScope: string | null
}

/**
 * A recovered worker's Dispatch still records its stale handle as assignee; its recovered terminal
 * stands in for it wherever the assignee's live pane and process are probed, such as its bound Run.
 */
export function asRecoveredAssignee<D extends { id: string; assignee_handle: string | null }>(
  dispatch: D,
  recovered: Pick<RemintedWorkerReporter, 'dispatchId' | 'handle'> | null | undefined
): D {
  return recovered?.dispatchId === dispatch.id
    ? { ...dispatch, assignee_handle: recovered.handle }
    : dispatch
}

/** The Dispatch identity recorded for a handle, from whichever store owns it: a local Dispatch or a
 *  federated attachment this host runs for another computer's Run. */
type RecordedReporter = {
  dispatchId: string
  store: 'local' | 'remote'
  active: boolean
  paneKey: string | null
  processIncarnation: string | null
  hostScope: string | null
  createdAt: string
}

function recordedReporter(
  db: OrchestrationDb,
  handle: string,
  candidateDispatchId: string | undefined
): RecordedReporter | null {
  // Two working owners, in either store, are never unambiguous, whatever newer finished records hide
  // them. A request naming a server-owned record selects only between finished histories.
  const working = db.remoteStops.findWorkingDispatchesForTerminal(handle)
  if (working.local.length + working.remote.length > 1) {
    return null
  }
  // Same order as admission: the handle's working Dispatch, else the last one it finished.
  const dispatch =
    db.dispatchLookup.getActiveDispatchForIdentity(handle) ??
    db.dispatchLookup.getLatestDispatchForTerminal(handle)
  const local: RecordedReporter | null = dispatch
    ? {
        dispatchId: dispatch.id,
        store: 'local',
        active: dispatch.status === 'pending' || dispatch.status === 'dispatched',
        paneKey: dispatch.assignee_pane_key,
        processIncarnation: dispatch.process_incarnation,
        hostScope: dispatch.host_scope,
        createdAt: dispatch.created_at
      }
    : null
  const workingRemote = working.remote[0]
  const attachment = workingRemote
    ? db.remoteAttachments.getRemoteDispatchAttachment(workingRemote)
    : db.remoteStops.findLatestRemoteAttachmentForTerminal(handle)
  const remote: RecordedReporter | null = attachment
    ? {
        dispatchId: attachment.dispatch_id,
        store: 'remote',
        // Still potentially live: custody below then requires it to be its pane's working owner.
        active: attachment.dispatch_id === workingRemote,
        paneKey: attachment.pane_key,
        processIncarnation: attachment.process_incarnation,
        // The attachment records no host; its terminal resource records the one it attached on.
        hostScope:
          db.workerTerminals.getWorkerTerminalResourceByOwner(attachment.dispatch_id)?.host_scope ??
          null,
        createdAt: attachment.created_at
      }
    : null
  if (local && remote) {
    // One handle recorded in both stores: the single working owner, if any. When both finished, a
    // request naming a server-owned record of this handle's own local Dispatch selects it; every
    // identity and custody check below still decides.
    if (local.active || remote.active) {
      return local.active ? local : remote
    }
    return candidateDispatchId && candidateDispatchId === local.dispatchId ? local : null
  }
  return local ?? remote
}

/** Whether the pane still belongs to this Dispatch, as its current handle would resolve it. */
function ownsPaneNow(
  db: OrchestrationDb,
  recorded: RecordedReporter,
  handle: string,
  paneKey: string,
  staleHandle: string
): boolean {
  const activeLocal = db.dispatchLookup.getActiveDispatchForIdentity(handle, paneKey)
  const activeRemote = db.remoteStops.findActiveRemoteAttachmentForPane(paneKey)
  if (recorded.active) {
    return recorded.store === 'local'
      ? activeLocal?.id === recorded.dispatchId && !activeRemote
      : activeRemote?.dispatch_id === recorded.dispatchId && !activeLocal
  }
  if (activeLocal || activeRemote) {
    return false
  }
  const latestLocal = db.dispatchLookup.getLatestDispatchForTerminal(handle, paneKey)
  const latestRemote = db.remoteStops.findLatestRemoteAttachmentForPane(paneKey)
  // A finished owner keeps the pane only while no later Dispatch from the other store ran there. The
  // stores share no sequence and their clocks step by seconds, so a tie with another terminal's record
  // is refused; a record of this same stale handle was already weighed when this one was chosen.
  const laterInOtherStore = (other: { terminal: string | null; createdAt: string } | undefined) =>
    Boolean(other && other.terminal !== staleHandle && other.createdAt >= recorded.createdAt)
  return recorded.store === 'local'
    ? latestLocal?.id === recorded.dispatchId &&
        !laterInOtherStore(
          latestRemote && {
            terminal: latestRemote.terminal_handle,
            createdAt: latestRemote.created_at
          }
        )
    : latestRemote?.dispatch_id === recorded.dispatchId &&
        !laterInOtherStore(
          latestLocal && {
            terminal: latestLocal.assignee_handle,
            createdAt: latestLocal.created_at
          }
        )
}

/**
 * A worker's env handle goes stale when a restarted runtime reissues the handle of its surviving PTY.
 * Recover the reporter only when its declared handle no longer names any terminal, its env names that
 * handle and the Dispatch's own pane, the Dispatch's exact recorded process incarnation is held by a
 * terminal on the recorded host in that pane, and no other Dispatch has since taken the pane.
 *
 * The env handle and pane are caller-selected consistency evidence, not OS caller authentication: the
 * profile's runtime token is the trust boundary, and any holder can already report as a worker's current
 * handle. The incarnation match proves identity continuity in the runtime's PTY records, not fresh
 * liveness. A replacement process in the same pane has a new incarnation and is never recovered.
 */
export function resolveRemintedWorkerReporter(
  runtime: RemintRuntime,
  db: OrchestrationDb,
  args: {
    from: string
    evidence: OrchestrationCompatibilityEvidence | undefined
    /** A local Dispatch the request names through a server-owned record, such as its resumed question. */
    candidateDispatchId?: string
  }
): RemintedWorkerReporter | null {
  const { from, evidence } = args
  if (!from.startsWith('term_') || runtime.parts.records.getTerminalPaneKey(from)) {
    return null
  }
  // Missing or mismatched env is not a consistent caller context, so nothing is recovered.
  if (evidence?.terminalHandle !== from || !evidence.paneKey) {
    return null
  }
  const recorded = recordedReporter(db, from, args.candidateDispatchId)
  if (
    !recorded?.paneKey ||
    !recorded.processIncarnation ||
    !isEquivalentPaneKey(recorded.paneKey, evidence.paneKey)
  ) {
    return null
  }
  const handle = runtime.parts.records.resolveTerminalHandleByProcessIncarnation(
    recorded.processIncarnation,
    recorded.hostScope
  )
  if (!handle || handle === from) {
    return null
  }
  const paneKey = runtime.parts.records.getTerminalPaneKey(handle)
  const processIncarnation = runtime.parts.records.getTerminalProcessIncarnation(handle)
  if (!paneKey || !processIncarnation) {
    return null
  }
  const current = { dispatchId: recorded.dispatchId, paneKey, processIncarnation }
  const exact =
    recorded.store === 'local'
      ? db.workerStops.isDispatchProcessCurrent(current)
      : db.remoteAuthority.isRemoteAttachmentProcessCurrent(current)
  if (!exact || !ownsPaneNow(db, recorded, handle, paneKey, from)) {
    return null
  }
  return {
    dispatchId: recorded.dispatchId,
    handle,
    paneKey,
    processIncarnation,
    hostScope: recorded.hostScope
  }
}

/**
 * A handle no terminal answers to (no pane and no process) whose own recorded Dispatch or attachment
 * pinned a process. Only exact-incarnation recovery may speak for it; a headless terminal still has a
 * process, and a legacy record without an incarnation pinned none.
 */
function isRecordedStaleWorkerHandle(
  runtime: RemintRuntime,
  db: OrchestrationDb,
  from: string
): boolean {
  if (
    !from.startsWith('term_') ||
    runtime.parts.records.getTerminalPaneKey(from) ||
    runtime.parts.records.getTerminalProcessIncarnation(from)
  ) {
    return false
  }
  const local =
    db.dispatchLookup.getActiveDispatchForIdentity(from) ??
    db.dispatchLookup.getLatestDispatchForTerminal(from)
  return Boolean(
    local?.process_incarnation ||
    db.remoteStops.findLatestRemoteAttachmentForTerminal(from)?.process_incarnation
  )
}

/**
 * The pane and process a terminal reporter speaks for. Attested hook identity wins; otherwise the
 * declared handle's own terminal; otherwise, for a restart-reissued handle, its exact-incarnation remint.
 * The remint is re-resolved at admission so a process replaced or a pane taken after entry is refused.
 */
export function resolveWorkerReporterIdentity(
  runtime: RemintRuntime,
  db: OrchestrationDb,
  args: {
    from: string
    /** The hook-attested caller, which speaks for `from` only when it names that same handle. */
    authority:
      | Pick<
          OrchestrationCompatibilityCallerAuthority,
          'terminalHandle' | 'paneKey' | 'processIncarnation'
        >
      | undefined
    sessionCaller: OrchestrationEntryCaller | undefined
    evidence: OrchestrationCompatibilityEvidence | undefined
    candidateDispatchId?: string
  }
): {
  paneKey: string | null
  processIncarnation: () => string | null
  /** The Dispatch a restart-reissued handle was recovered to at entry; the request stays pinned to it. */
  recovered: RemintedWorkerReporter | null
  /** A known stale worker handle that recovery could not prove: no weaker handle or pane lookup may
   *  stand in for it. */
  unrecoveredStaleWorker: () => boolean
} {
  const { from } = args
  const session = sessionCallerOf(args.sessionCaller)
  const structuredSession =
    session && session.address === from && isStructuredWorkerHandle(from) ? session : undefined
  // Why: attested hook identity survives graph remount; caller params never supply lifecycle authority.
  const attested = args.authority?.terminalHandle === from ? args.authority : undefined
  const declaredPaneKey =
    attested?.paneKey ??
    structuredSession?.paneKey ??
    runtime.parts.records.getTerminalPaneKey(from)
  const remint = () =>
    args.sessionCaller || attested || declaredPaneKey
      ? null
      : resolveRemintedWorkerReporter(runtime, db, {
          from,
          evidence: args.evidence,
          candidateDispatchId: args.candidateDispatchId
        })
  const reminted = remint()
  // The re-read must still speak for the same Dispatch, terminal, host, pane and process that routing
  // already used, so a record rewritten after entry cannot carry the request over to another.
  const remintedAgain = (entry: RemintedWorkerReporter): string | null => {
    const again = remint()
    return again?.dispatchId === entry.dispatchId &&
      again.handle === entry.handle &&
      again.hostScope === entry.hostScope &&
      isEquivalentPaneKey(again.paneKey, entry.paneKey) &&
      again.processIncarnation === entry.processIncarnation
      ? again.processIncarnation
      : null
  }
  return {
    paneKey: declaredPaneKey ?? reminted?.paneKey ?? null,
    processIncarnation: () =>
      attested?.processIncarnation ??
      (structuredSession
        ? structuredWorkerProcessIncarnation(structuredSession.orcaSessionId)
        : reminted
          ? remintedAgain(reminted)
          : runtime.parts.records.getTerminalProcessIncarnation(from)),
    recovered: reminted,
    unrecoveredStaleWorker: () =>
      !reminted &&
      !args.sessionCaller &&
      !attested &&
      !declaredPaneKey &&
      isRecordedStaleWorkerHandle(runtime, db, from)
  }
}
