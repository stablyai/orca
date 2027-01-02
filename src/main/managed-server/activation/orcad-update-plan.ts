import { toSafeDisplayLine } from '#shared/text/display-text-safety'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { OrcadActivationRecord } from './orcad-activation-record'
import {
  ORCAD_UPDATE_CHATS_RUNNING_CODE,
  ORCAD_UPDATE_LEGACY_CHATS_CODE,
  ORCAD_UPDATE_CHATS_UNCOUNTED_CODE
} from '#shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import {
  countOrcadTerminals,
  describeOrcadLiveWork,
  formatOrcadTerminalCensusFailure,
  orcadUpdateChatBlockers,
  isAnsweredOrcadTerminalCensus,
  type OrcadTerminalCensus
} from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import {
  assessHostDaemonProtocols,
  assessOrcadLiveDaemonCrossing,
  describeDaemonProtocols
} from './orcad-daemon-protocol-crossing'

import type {
  OrcadDaemonProtocolFacts,
  OrcadLiveDaemonCrossing
} from './orcad-daemon-protocol-crossing'
import { planPastStoppedIncumbent } from './orcad-stopped-incumbent-plan'

export type OrcadUpdateDecision =
  | { action: 'noop'; reason: string }
  | {
      action: 'proceed'
      preservesLiveDaemon: boolean
      notes: string[]
    }
  | {
      action: 'defer'
      code: OrcadUpdateDeferCode
      reason: string
      /** Full force may pass this: an answered, uncounted census, once the candidate proves no daemon. */
      forceable?: true
      /** Counted live terminals the update would carry across; only on a terminals-running deferral. */
      liveTerminals?: number
      firstBlockingChatTitle?: string
    }

/** A preview cannot stand in for a fenced assessment immediately before stop. */
export function refuseIncompleteRecount(
  first: OrcadTerminalCensus,
  recounted: OrcadTerminalCensus
): OrcadUpdateDecision | null {
  if (
    (first.updateBlockingChats !== undefined || recounted.updateBlockingChats !== undefined) &&
    ((recounted.admissionClosedUntil ?? 0) <= 0 ||
      orcadUpdateChatBlockers(recounted) == null ||
      (first.updateBlockingChats === undefined && recounted.updateBlockingChats === 0))
  ) {
    return {
      action: 'defer',
      code: ORCAD_UPDATE_CHATS_UNCOUNTED_CODE,
      reason: 'Orca could not verify chat safety immediately before restart. Nothing was stopped.'
    }
  }
  return typeof first.inProcessSessions === 'number' &&
    typeof recounted.inProcessSessions !== 'number'
    ? {
        action: 'defer',
        code: 'orcad_update_terminal_census_unavailable',
        reason:
          'The server could not count the terminals it runs itself right before the stop, so ' +
          'nothing was stopped. Orca will try the update again.'
      }
    : null
}

/** Only the legacy confirmation accepts new messages racing handoff. Neither confirmation passes an unknown count. */
export type OrcadUpdateForce = boolean | 'live-terminals' | 'legacy-chats'

export type OrcadUpdateDeferCode =
  | 'orcad_update_terminals_running'
  | 'orcad_update_terminal_census_unavailable'
  | 'orcad_update_strands_live_terminals'
  | 'orcad_update_daemon_protocol_unverifiable'
  | 'orcad_update_ends_in_process_terminals'
  | typeof ORCAD_UPDATE_CHATS_RUNNING_CODE
  | typeof ORCAD_UPDATE_LEGACY_CHATS_CODE
  | typeof ORCAD_UPDATE_CHATS_UNCOUNTED_CODE

type OrcadUpdatePlanInput = {
  record: OrcadActivationRecord
  candidateVersion: string
  census: OrcadTerminalCensus
  candidateDaemonProtocol: OrcadDaemonProtocolFacts
  /** Daemon generations the candidate found alive on the host; consulted when the census cannot name them, or under force when it is uncounted. */
  hostDaemonProtocols?: readonly number[]
  force?: OrcadUpdateForce
}

/** Defer live-session mixed-build pairs unless the operator chooses force; force cannot authorize an unsupported daemon protocol. */
export function planOrcadUpdate(input: OrcadUpdatePlanInput): OrcadUpdateDecision {
  const { census } = input
  if (input.record.active === input.candidateVersion) {
    return {
      action: 'noop',
      reason: `${input.candidateVersion} is already the active version; nothing to restart.`
    }
  }
  // Every server that counts sessions counts these too; if it cannot, liveSessions is null and only full force passes, below.
  const inProcess = census.inProcessSessions ?? 0
  // In-process terminals cannot survive restart; force cannot override a counted one, with or without a daemon.
  if (inProcess > 0) {
    return deferForInProcessTerminals(inProcess)
  }
  const crossing = assessOrcadLiveDaemonCrossing(
    census,
    input.candidateDaemonProtocol,
    input.hostDaemonProtocols
  )
  // Force can accept mixed builds, never unreachable terminals.
  if (crossing.state === 'strands-live-terminals') {
    return deferForUnattachableDaemons(input.candidateVersion, crossing.unattachable)
  }
  const { liveSessions } = census
  // A dead incumbent is no reason to wait forever; the candidate's daemon probe decides (#52171).
  if (liveSessions === null && census.incumbentStopped) {
    return planPastStoppedIncumbent(input)
  }
  const chatsHold = chatDeferral(census, input.force)
  if (chatsHold) {
    return chatsHold
  }
  return liveSessions === null
    ? planUncountedSessions(input, crossing)
    : planCountedSessions(input, crossing, liveSessions)
}

function deferForInProcessTerminals(inProcess: number): OrcadUpdateDecision {
  return {
    action: 'defer',
    code: 'orcad_update_ends_in_process_terminals',
    reason:
      `${inProcess} terminal${inProcess === 1 ? ' runs' : 's run'} inside the orcad process ` +
      'itself because its terminal daemon is degraded or not running. Any restart ends ' +
      `${inProcess === 1 ? 'it' : 'them'}, and forcing the update cannot keep ` +
      `${inProcess === 1 ? 'it' : 'them'} alive. Close ${inProcess === 1 ? 'it' : 'them'}, ` +
      'then update.'
  }
}

/** Direct providers can be busy even on hosts with no terminals or relays. */
function chatDeferral(
  census: OrcadTerminalCensus,
  force: OrcadUpdateForce | undefined
): OrcadUpdateDecision | null {
  // Full force passes chats only while nothing assessed which of them block this update.
  if (force === true && census.updateBlockingChats === undefined) {
    return null
  }
  const chats = orcadUpdateChatBlockers(census)
  if (typeof chats === 'number' && chats > 0) {
    const title = toSafeDisplayLine(census.firstBlockingChatTitle ?? '')
    return {
      action: 'defer',
      code: ORCAD_UPDATE_CHATS_RUNNING_CODE,
      ...(title
        ? {
            firstBlockingChatTitle:
              title.length > 80 ? `${sliceAtCodeUnitLimit(title, 79)}…` : title
          }
        : {}),
      reason:
        `Restarting this server could interrupt ${chats} chat${chats === 1 ? '' : 's'}. ` +
        'Wait for current turns to finish, then update again.'
    }
  }
  // Hosts predating chat counts can still upgrade when their daemon is idle.
  const predatesChatCounts = chats === undefined
  if (chats === null || (predatesChatCounts && (census.liveSessions ?? 0) > 0)) {
    return {
      action: 'defer',
      code: ORCAD_UPDATE_CHATS_UNCOUNTED_CODE,
      reason:
        'Orca could not verify that chats would survive this restart. Try again when the host is idle.'
    }
  }
  return null
}

function deferForUnattachableDaemons(
  candidateVersion: string,
  unattachable: readonly number[]
): OrcadUpdateDecision {
  return {
    action: 'defer',
    code: 'orcad_update_strands_live_terminals',
    reason:
      `A terminal daemon on this host speaks ${describeDaemonProtocols(unattachable)}, ` +
      `which orcad ${candidateVersion} cannot attach to. Restarting now would leave ` +
      'any terminals or kept chats it runs unreachable. Update when both have finished.'
  }
}

function uncountedCensusReason(census: OrcadTerminalCensus): string {
  const detail = census.unverifiableCause
    ? ` (${formatOrcadTerminalCensusFailure(census.unverifiableCause)})`
    : ''
  return (
    `The terminal daemon did not answer a session count${detail}, so this update cannot tell ` +
    'whether work is running on the host. Retry, or force the update: compatible terminal ' +
    'daemons stay running across the restart, and any terminals orcad runs itself end.'
  )
}

/** The server is not proven stopped and its session count is unknown: only full force can go on. */
function planUncountedSessions(
  input: OrcadUpdatePlanInput,
  crossing: OrcadLiveDaemonCrossing
): OrcadUpdateDecision {
  const { census } = input
  const fullForce = input.force === true
  const answered = isAnsweredOrcadTerminalCensus(census)
  const hostProbe =
    answered && fullForce && !census.legacyChatHandoff && input.hostDaemonProtocols !== undefined
      ? assessHostDaemonProtocols(input.hostDaemonProtocols, input.candidateDaemonProtocol)
      : null
  if (hostProbe?.state === 'strands-live-terminals') {
    return deferForUnattachableDaemons(input.candidateVersion, hostProbe.unattachable)
  }
  // The census answered and the candidate proved every daemon generation dead: no daemon terminal can be stranded.
  if (hostProbe?.state === 'no-live-daemons') {
    return {
      action: 'proceed',
      preservesLiveDaemon: false,
      notes: [
        census.inProcessSessions === 0
          ? 'Forced while no terminal daemon is running and orcad runs no terminals itself.'
          : 'Forced while no terminal daemon is running. This orcad cannot count the terminals ' +
            'it runs itself, and they end with the restart.'
      ]
    }
  }
  // The census answered and the candidate proved every live daemon attachable: keep them running.
  if (hostProbe?.state === 'attachable') {
    return {
      action: 'proceed',
      preservesLiveDaemon: true,
      notes: [
        census.inProcessSessions === 0
          ? 'Forced with an uncounted daemon census after verifying every live daemon is ' +
            'attachable and orcad runs no terminals itself. Live daemons stay running across ' +
            'the restart, and outgoing version directories stay pinned against GC.'
          : 'Forced with an uncounted daemon census after verifying every live daemon is ' +
            'attachable. Live daemons stay running across the restart, and any terminals ' +
            'orcad runs itself end.'
      ]
    }
  }
  // A census that never reached a daemon names the check that blocked it, not a silent daemon (#51014).
  if (census.unansweredBecause && !fullForce) {
    return {
      action: 'defer',
      code: 'orcad_update_terminal_census_unavailable',
      reason:
        `${census.unansweredBecause} So this update cannot tell whether work is running ` +
        'on the host, and it waits. Retry once that clears.'
    }
  }
  if (
    (fullForce || census.legacyChatHandoff || (input.force && !answered)) &&
    crossing.state === 'unverifiable'
  ) {
    return deferForUnknownProtocol(input)
  }
  if (!fullForce) {
    return {
      action: 'defer',
      code: 'orcad_update_terminal_census_unavailable',
      // Only a census the server answered can pass on a later full force.
      ...(answered ? { forceable: true } : {}),
      reason: uncountedCensusReason(census)
    }
  }
  if (!answered || census.legacyChatHandoff) {
    return deferForUnknownProtocol(input)
  }
  // A fallback: no released server names its daemon protocol without also counting sessions.
  return {
    action: 'proceed',
    // Unknown census must preserve possible live sessions; never assume the daemon replaceable.
    preservesLiveDaemon: true,
    notes: [
      'Forced with an unverifiable session count. Planning as if terminals are live: the ' +
        'daemon will be preserved across the restart, and the outgoing version directory ' +
        'stays pinned against GC.'
    ]
  }
}

function deferForUnknownProtocol(input: OrcadUpdatePlanInput): OrcadUpdateDecision {
  const { census, candidateVersion } = input
  const detail = census.unverifiableCause
    ? ` (${formatOrcadTerminalCensusFailure(census.unverifiableCause)})`
    : ''
  return {
    action: 'defer',
    code: 'orcad_update_daemon_protocol_unverifiable',
    // Under full force an unwoken incumbent still names its check, not a silent daemon (#51014).
    reason: census.unansweredBecause
      ? `${census.unansweredBecause} So this update cannot show that orcad ` +
        `${candidateVersion} will reach any terminals it is forced past. Retry once ` +
        'that clears.'
      : `The terminal daemon did not report its protocol${detail}, so this update cannot show ` +
        `that orcad ${candidateVersion} can reconnect to running terminals or kept chats. Retry ` +
        'when the daemon answers or has stopped.'
  }
}

function planCountedSessions(
  input: OrcadUpdatePlanInput,
  crossing: OrcadLiveDaemonCrossing,
  liveSessions: number
): OrcadUpdateDecision {
  const { census } = input
  const onlyKeptChats =
    liveSessions > 0 && liveSessions === census.liveRelays && census.updateBlockingChats === 0
  if (
    (input.force || onlyKeptChats || census.legacyChatHandoff) &&
    crossing.state === 'unverifiable'
  ) {
    // A counted census can never pass on a later force.
    return deferForUnknownProtocol(input)
  }
  if (census.legacyChatHandoff && input.force !== 'legacy-chats') {
    return {
      action: 'defer',
      code: ORCAD_UPDATE_LEGACY_CHATS_CODE,
      reason:
        'Current chats and terminals can keep running. This older server could interrupt messages sent during the update. Wait until it finishes to send more.'
    }
  }
  // Kept chats with an unknown protocol were deferred above, so this daemon is attachable.
  if (onlyKeptChats) {
    return {
      action: 'proceed',
      preservesLiveDaemon: true,
      notes: ['The existing daemon keeps the chats running across the server restart.']
    }
  }
  if (liveSessions > 0) {
    const liveWork = describeOrcadLiveWork(liveSessions, census.liveRelays)
    if (!input.force) {
      const terminals = countOrcadTerminals(census)
      return {
        action: 'defer',
        code: 'orcad_update_terminals_running',
        ...(terminals ? { liveTerminals: terminals } : {}),
        reason:
          `This host has ${liveWork}. ` +
          'The restart would not kill them — the daemon is preserved — but the host would run ' +
          `orcad ${input.candidateVersion} against a daemon forked from ` +
          `${input.record.active ?? 'the previous build'} until they all exit. Update when the ` +
          'host is idle, or force it.'
      }
    }
    // Any force may pass, 'legacy-chats' too: the daemon is kept, so its terminals survive.
    return {
      action: 'proceed',
      preservesLiveDaemon: true,
      notes: [
        `Forced with ${liveWork}. They survive ` +
          'the restart on the existing daemon; the outgoing version directory stays pinned ' +
          'against GC because that daemon was forked from it.'
      ]
    }
  }
  return {
    action: 'proceed',
    // At zero sessions daemon-init can safely replace the old daemon.
    preservesLiveDaemon: false,
    notes: [
      'No terminals are running, so the daemon is replaced by one forked from the new bundle.'
    ]
  }
}
