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
  orcadUpdateChatBlockers,
  isAnsweredOrcadTerminalCensus,
  type OrcadTerminalCensus
} from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import {
  assessOrcadLiveDaemonCrossing,
  describeDaemonProtocols
} from './orcad-daemon-protocol-crossing'

import type { OrcadDaemonProtocolFacts } from './orcad-daemon-protocol-crossing'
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
      /** Live terminals counted at deferral, including on hosts too old to report chats. */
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

/** Defer live-session mixed-build pairs unless the operator chooses force; force cannot authorize an unsupported daemon protocol. */
export function planOrcadUpdate(input: {
  record: OrcadActivationRecord
  candidateVersion: string
  census: OrcadTerminalCensus
  candidateDaemonProtocol: OrcadDaemonProtocolFacts
  /** Daemon generations the candidate found alive on the host; consulted when the census cannot name them, or under force when it is uncounted. */
  hostDaemonProtocols?: readonly number[]
  force?: OrcadUpdateForce
}): OrcadUpdateDecision {
  if (input.record.active === input.candidateVersion) {
    return {
      action: 'noop',
      reason: `${input.candidateVersion} is already the active version; nothing to restart.`
    }
  }
  // An uncounted or pre-field in-process count stays unknown here; only force may pass it, below.
  const inProcess = input.census.inProcessSessions ?? 0
  // In-process terminals cannot survive restart; force cannot override a counted one, with or without a daemon.
  if (inProcess > 0) {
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
  const crossing = assessOrcadLiveDaemonCrossing(
    input.census,
    input.candidateDaemonProtocol,
    input.hostDaemonProtocols
  )
  // Force can accept mixed builds, never unreachable terminals.
  if (crossing.state === 'strands-live-terminals') {
    return {
      action: 'defer',
      code: 'orcad_update_strands_live_terminals',
      reason:
        `A terminal daemon on this host speaks ${describeDaemonProtocols(crossing.unattachable)}, ` +
        `which orcad ${input.candidateVersion} cannot attach to. Restarting now would leave ` +
        'any terminals or kept chats it runs unreachable. Update when both have finished.'
    }
  }
  const { liveSessions } = input.census
  // A dead incumbent is no reason to wait forever; the candidate's daemon probe decides (#52171).
  if (liveSessions === null && input.census.incumbentStopped) {
    return planPastStoppedIncumbent(input)
  }
  // Direct providers can be busy even on hosts with no terminals or relays.
  const chats = orcadUpdateChatBlockers(input.census)
  const protectChats = input.force !== true || input.census.updateBlockingChats !== undefined
  if (typeof chats === 'number' && chats > 0 && protectChats) {
    const title = toSafeDisplayLine(input.census.firstBlockingChatTitle ?? '')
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
  if (
    (chats === null || (chats === undefined && liveSessions !== null && liveSessions > 0)) &&
    protectChats
  ) {
    const terminals = chats === undefined ? countOrcadTerminals(input.census) : null
    return {
      action: 'defer',
      code: ORCAD_UPDATE_CHATS_UNCOUNTED_CODE,
      ...(terminals ? { liveTerminals: terminals } : {}),
      reason: terminals
        ? 'This server can’t tell if chats are running. Let chats finish, then save your work and close all Orca terminals on this host, including idle shells. Try updating again.'
        : 'Orca could not verify that chats would survive this restart. Try again when the host is idle.'
    }
  }
  // The census answered and the candidate proved every daemon generation dead: no daemon terminal can be stranded.
  if (
    liveSessions === null &&
    input.census.liveRelays !== null &&
    input.force === true &&
    input.hostDaemonProtocols?.length === 0 &&
    isAnsweredOrcadTerminalCensus(input.census)
  ) {
    return {
      action: 'proceed',
      preservesLiveDaemon: false,
      notes: [
        input.census.inProcessSessions === 0
          ? 'Forced while no terminal daemon is running and orcad runs no terminals itself.'
          : 'Forced while no terminal daemon is running. This orcad cannot count the terminals ' +
            'it runs itself, and they end with the restart.'
      ]
    }
  }
  // Only an uncounted census the server answered can pass on a later force; a counted one never can.
  const forceable =
    liveSessions === null &&
    input.census.liveRelays !== null &&
    isAnsweredOrcadTerminalCensus(input.census)
  // A census that never reached a daemon names the check that blocked it, not a silent daemon (#51014).
  if (liveSessions === null && input.census.unansweredBecause && input.force !== true) {
    return {
      action: 'defer',
      code: 'orcad_update_terminal_census_unavailable',
      reason:
        `${input.census.unansweredBecause} So this update cannot tell whether work is running ` +
        'on the host, and it waits. Retry once that clears.'
    }
  }
  const onlyKeptChats =
    liveSessions !== null &&
    liveSessions > 0 &&
    liveSessions === input.census.liveRelays &&
    input.census.updateBlockingChats === 0
  const legacy = input.census.legacyChatHandoff
  if ((input.force || onlyKeptChats || legacy) && crossing.state === 'unverifiable') {
    return {
      action: 'defer',
      code: 'orcad_update_daemon_protocol_unverifiable',
      ...(forceable ? { forceable: true } : {}),
      // Under full force an unwoken incumbent still names its check, not a silent daemon (#51014).
      reason: input.census.unansweredBecause
        ? `${input.census.unansweredBecause} So this update cannot show that orcad ` +
          `${input.candidateVersion} will reach any terminals it is forced past. Retry once ` +
          'that clears.'
        : 'The terminal daemon did not report its protocol, so this update cannot show that ' +
          `orcad ${input.candidateVersion} can reconnect to running terminals or kept chats. Retry ` +
          'when the daemon answers or has stopped.'
    }
  }
  if (liveSessions === null) {
    if (input.force !== true) {
      return {
        action: 'defer',
        code: 'orcad_update_terminal_census_unavailable',
        ...(forceable ? { forceable: true } : {}),
        reason:
          'The terminal daemon did not answer a session count, so this update cannot tell ' +
          'whether work is running on the host. Retry, or force the update: it goes ahead only ' +
          'if no terminal daemon is running, and terminals orcad runs itself end.'
      }
    }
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
  if (legacy && input.force !== 'legacy-chats') {
    return {
      action: 'defer',
      code: ORCAD_UPDATE_LEGACY_CHATS_CODE,
      reason:
        'Current chats and terminals can keep running. This older server could interrupt messages sent during the update. Wait until it finishes to send more.'
    }
  }
  if (onlyKeptChats && crossing.state === 'attachable') {
    return {
      action: 'proceed',
      preservesLiveDaemon: true,
      notes: ['The existing daemon keeps the chats running across the server restart.']
    }
  }
  if (liveSessions > 0 && !input.force) {
    const terminals = countOrcadTerminals(input.census)
    return {
      action: 'defer',
      code: 'orcad_update_terminals_running',
      ...(terminals ? { liveTerminals: terminals } : {}),
      reason:
        `This host has ${describeOrcadLiveWork(liveSessions, input.census.liveRelays)}. ` +
        'The restart would not kill them — the daemon is preserved — but the host would run ' +
        `orcad ${input.candidateVersion} against a daemon forked from ` +
        `${input.record.active ?? 'the previous build'} until they all exit. Update when the ` +
        'host is idle, or force it.'
    }
  }
  if (liveSessions > 0) {
    return {
      action: 'proceed',
      preservesLiveDaemon: true,
      notes: [
        `Forced with ${describeOrcadLiveWork(liveSessions, input.census.liveRelays)}. They survive ` +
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
