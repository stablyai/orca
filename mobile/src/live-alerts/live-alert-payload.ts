import { translate } from '../i18n/mobile-i18n'
import { toHostSessionPaneKey } from '../../../src/shared/workspace-layout/terminal-surface-id'
import {
  STATUS_TEXT_MAX,
  SUB_TEXT_MAX,
  agentLabel,
  finishedLine,
  rawWorkingLine,
  truncateStatusText,
  waitingLine
} from './live-agent-status-text'
import { isActiveLiveAgent, lastFinishedAgent, primaryLiveAgent } from './live-agent-summary'
import { withElapsed } from './live-alert-elapsed'
import type { LiveAgent, LiveAlertPayload, LiveAlertTarget } from './live-alert-types'

// Status-bar chip words: 7 characters or fewer, so the 96 dp chip shows them whole.
export const CHIP_WORKING = 'Working'
export const CHIP_APPROVE = 'Approve'
export const CHIP_REPLY = 'Reply'
export const CHIP_DONE = 'Done'
export const CHIP_STOPPED = 'Stopped'
export const CHIP_OFFLINE = 'Offline'

/** Live Updates show a chip of 7 characters at most; a longer translation falls back to English. */
export const CHIP_MAX = 7

const WORKSPACE_MAX = 28
const HOST_NAME_MAX = 18

export type LivePayloadInput = {
  startedAt: number
  /** Every agent seen active since the session started. */
  sessionKeys: ReadonlySet<string>
  /** The agents read from hosts whose data is current. */
  agents: readonly LiveAgent[]
}

/** Where a tap on the notification opens: the agent's session, as push taps do. */
export function liveAlertTarget(agent: LiveAgent): LiveAlertTarget {
  return {
    hostId: agent.hostId,
    worktreeId: agent.worktreeId,
    paneKey: toHostSessionPaneKey(agent.paneKey),
    ...(agent.executionHost ? { executionHost: agent.executionHost } : {})
  }
}

function sessionAgents(input: LivePayloadInput): LiveAgent[] {
  return input.agents.filter((agent) => input.sessionKeys.has(agent.key))
}

function spansHosts(agents: readonly LiveAgent[]): boolean {
  return new Set(agents.map((agent) => agent.hostId)).size > 1
}

// "{agent} · {workspace}", plus the desktop when agents run on several, plus "+k more".
function subTextFor(agent: LiveAgent, withHost: boolean, others: number): string {
  const parts = [agentLabel(agent.agentType), truncateStatusText(agent.workspace, WORKSPACE_MAX)]
  if (withHost) {
    parts.push(truncateStatusText(agent.hostName, HOST_NAME_MAX))
  }
  if (others > 0) {
    parts.push(translate('liveAlerts.moreAgents', '+{{count}} more', { count: others }))
  }
  return truncateStatusText(parts.join(' · '), SUB_TEXT_MAX)
}

function liveTitle(waiting: readonly LiveAgent[], working: number): string {
  if (waiting.length === 1) {
    return waiting[0].need === 'approval'
      ? translate('liveAlerts.title.approval', 'Needs your approval')
      : translate('liveAlerts.title.input', 'Needs your input')
  }
  if (waiting.length > 1) {
    return translate('liveAlerts.title.severalNeedYou', '{{count}} agents need you', {
      count: waiting.length
    })
  }
  return working === 1
    ? translate('liveAlerts.title.working', 'Agent working')
    : translate('liveAlerts.title.severalWorking', '{{count}} agents working', { count: working })
}

/** A translated chip word, or the English one when the translation would not fit. */
function chip(key: string, fallback: string): string {
  const text = translate(key, fallback)
  return text.length <= CHIP_MAX ? text : fallback
}

function liveChip(primary: LiveAgent): string {
  if (primary.phase !== 'waiting') {
    return chip('liveAlerts.chip.working', CHIP_WORKING)
  }
  return primary.need === 'approval'
    ? chip('liveAlerts.chip.approve', CHIP_APPROVE)
    : chip('liveAlerts.chip.reply', CHIP_REPLY)
}

function finishedTitle(done: number, stopped: number): string {
  if (stopped === 0) {
    return done > 1
      ? translate('liveAlerts.title.severalDone', '{{count}} agents done', { count: done })
      : translate('liveAlerts.title.done', 'Done')
  }
  if (done === 0) {
    return stopped > 1
      ? translate('liveAlerts.title.severalStopped', '{{count}} agents stopped', { count: stopped })
      : translate('liveAlerts.title.stopped', 'Agent stopped')
  }
  return translate('liveAlerts.title.doneAndStopped', '{{done}} done, {{stopped}} stopped', {
    done,
    stopped
  })
}

/** The ongoing notification while at least one agent works or waits; null when none does. */
export function buildLivePayload(
  input: LivePayloadInput,
  now = Date.now()
): LiveAlertPayload | null {
  const active = input.agents.filter(isActiveLiveAgent)
  const primary = primaryLiveAgent(active)
  if (!primary) {
    return null
  }
  const waiting = active.filter((agent) => agent.phase === 'waiting')
  const total = Math.max(input.sessionKeys.size, active.length)
  // Only a proven end counts as finished; an `unknown` agent is neither running nor done.
  const finished = sessionAgents(input).filter(isVerifiedFinish).length
  const line = primary.phase === 'waiting' ? waitingLine(primary) : rawWorkingLine(primary)
  return {
    phase: primary.phase === 'waiting' ? 'waiting' : 'working',
    title: liveTitle(waiting, active.length - waiting.length),
    // No native chronometer: ColorOS 17 strips a promoted card's body when one is set, so the
    // elapsed time is coarse text that changes once a minute.
    text: truncateStatusText(
      withElapsed(line, primary.phase === 'working' ? now - input.startedAt : 0),
      STATUS_TEXT_MAX
    ),
    subText: subTextFor(primary, spansHosts(sessionAgents(input)), active.length - 1),
    chipText: liveChip(primary),
    hideLabel: translate('liveAlerts.action.hide', 'Hide'),
    startedAt: input.startedAt,
    progress: total >= 2 ? Math.min(finished, total) : null,
    progressMax: total >= 2 ? total : null,
    indeterminate: total < 2 && primary.phase === 'working',
    targetJson: JSON.stringify(liveAlertTarget(primary))
  }
}

function buildFinishedPayload(
  input: LivePayloadInput,
  phase: 'lingering' | 'final'
): LiveAlertPayload {
  const session = sessionAgents(input)
  const done = session.filter((agent) => agent.phase === 'done').length
  const stopped = session.filter((agent) => agent.phase === 'failed' || agent.phase === 'stopped')
  const last = lastFinishedAgent(session)
  const total = input.sessionKeys.size
  // A session whose agents went stale without a result is not a completion; say so.
  const lostTrack = hasLostTrack(input)
  const text = last
    ? finishedLine(last)
    : lostTrack
      ? translate('liveAlerts.text.unknownOutcome', 'Status unknown')
      : translate('liveAlerts.text.finished', 'Finished')
  return {
    phase,
    title: lostTrack
      ? translate('liveAlerts.title.unknownOutcome', 'Status unknown')
      : finishedTitle(done, stopped.length),
    text: truncateStatusText(text, STATUS_TEXT_MAX),
    subText: last ? subTextFor(last, spansHosts(session), 0) : null,
    chipText:
      phase === 'lingering' && !lostTrack
        ? done === 0 && stopped.length > 0
          ? chip('liveAlerts.chip.stopped', CHIP_STOPPED)
          : chip('liveAlerts.chip.done', CHIP_DONE)
        : null,
    hideLabel: translate('liveAlerts.action.hide', 'Hide'),
    startedAt: input.startedAt,
    // Unknown agents never reached a terminal outcome, so they cannot fill a segment.
    progress: total >= 2 ? Math.min(done + stopped.length, total) : null,
    progressMax: total >= 2 ? total : null,
    indeterminate: false,
    targetJson: last ? JSON.stringify(liveAlertTarget(last)) : null
  }
}

/** Still ongoing for a few seconds after the last agent finished, so the result is seen. */
export function buildLingerPayload(input: LivePayloadInput): LiveAlertPayload {
  return buildFinishedPayload(input, 'lingering')
}

/**
 * The dismissable notification left behind when the session ends. Null when the push path already
 * announces completion: two alerts for one finish read as two events.
 */
export function buildFinalPayload(
  input: LivePayloadInput,
  options: { pushEnabled: boolean }
): LiveAlertPayload | null {
  // A completion push never announces an `unknown` session, so the card is the only signal then.
  if (!hasLostTrack(input) && shouldSkipFinalCard(options.pushEnabled)) {
    return null
  }
  return buildFinishedPayload(input, 'final')
}

/** True when the session has an agent whose end was never proven, and no proven outcome at all. */
export function hasLostTrack(input: LivePayloadInput): boolean {
  const session = sessionAgents(input)
  return lastFinishedAgent(session) === null && session.some((agent) => agent.phase === 'unknown')
}

function isVerifiedFinish(agent: LiveAgent): boolean {
  return agent.phase === 'done' || agent.phase === 'failed' || agent.phase === 'stopped'
}

/**
 * Push notifications already announce a finished agent. The live card is silent either way; this
 * decides whether it is shown at all.
 */
export function shouldSkipFinalCard(pushEnabled: boolean): boolean {
  return pushEnabled
}

/** No fresh rows from the desktop while agents were running there. */
export function buildDisconnectedPayload(
  startedAt: number,
  phase: 'working' | 'final'
): LiveAlertPayload {
  return {
    phase,
    title: translate('liveAlerts.title.disconnected', 'Disconnected'),
    text: translate('liveAlerts.text.disconnected', 'Lost connection to your desktop'),
    subText: null,
    chipText: phase === 'final' ? null : chip('liveAlerts.chip.offline', CHIP_OFFLINE),
    hideLabel: translate('liveAlerts.action.hide', 'Hide'),
    startedAt,
    progress: null,
    progressMax: null,
    indeterminate: false,
    targetJson: null
  }
}
