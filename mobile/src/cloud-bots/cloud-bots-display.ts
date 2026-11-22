import type { Translate } from '../i18n/mobile-i18n'
import type { CloudBotsGatewayFailure } from '../../../src/shared/cloud-bots-gateway/cloud-bots-gateway-client'
import type { RunBoard } from '../../../src/shared/cloud-bots/cloud-bots-board-wire'
import type { PublicationView, RunDetail } from '../../../src/shared/cloud-bots/cloud-bots-run-wire'
import { TERMINAL_RUN_PHASES } from '../../../src/shared/cloud-bots/cloud-bots-run-wire'

// What the phone shows for cloud bots, in the desktop's words. Phase, capabilities and permission
// are the server's; these helpers only name them and hide controls the server didn't allow.

const TERMINAL: ReadonlySet<string> = new Set(TERMINAL_RUN_PHASES)

export function isTerminalPhase(phase: string): boolean {
  return TERMINAL.has(phase)
}

export function runPhaseLabel(phase: string, t: Translate): string {
  switch (phase) {
    case 'queued':
      return t('cloudBots.phase.queued', 'Queued')
    case 'provisioning':
      return t('cloudBots.phase.provisioning', 'Starting')
    case 'working':
      return t('cloudBots.phase.working', 'Working')
    case 'waiting_capacity':
      return t('cloudBots.phase.waitingCapacity', 'Waiting')
    case 'waiting_host':
      return t('cloudBots.phase.waitingHost', 'Waiting for your computer')
    case 'needs_you':
      return t('cloudBots.phase.needsYou', 'Needs you')
    case 'publishing':
      return t('cloudBots.phase.publishing', 'Opening PR')
    case 'waiting_merge':
      return t('cloudBots.phase.waitingMerge', 'Waiting to merge')
    case 'finished':
      return t('cloudBots.phase.finished', 'Finished')
    case 'failed':
      return t('cloudBots.phase.failed', 'Failed')
    case 'stopped':
      return t('cloudBots.phase.stopped', 'Stopped')
    case 'delivery_failed':
      return t('cloudBots.phase.deliveryFailed', 'Reply not delivered')
    default:
      return t('cloudBots.phase.unknown', 'Updating')
  }
}

/** Why a run waits, or null when the server gave no reason this phone knows. */
export function waitReasonLabel(reason: string | null | undefined, t: Translate): string | null {
  if (!reason || reason === 'unknown') {
    return null
  }
  if (reason.startsWith('task:')) {
    return t('cloudBots.wait.task', 'Waiting on {{task}}', { task: reason.slice(5) })
  }
  switch (reason) {
    case 'capacity':
      return t('cloudBots.wait.capacity', 'Waiting for a free worker')
    case 'budget':
      return t('cloudBots.wait.budget', 'Waiting on the team budget')
    case 'question':
      return t('cloudBots.wait.question', 'Has a question')
    case 'review':
      return t('cloudBots.wait.review', 'Waiting for review')
    case 'no_reviewer':
      return t('cloudBots.wait.noReviewer', 'No reviewer available')
    case 'blocker':
      return t('cloudBots.wait.blocker', 'Blocked')
    case 'host':
      return t('cloudBots.wait.host', 'Waiting for your computer')
    case 'agent_login_needed':
      return t('cloudBots.wait.agentLogin', 'Needs a new agent login')
    case 'checks':
      return t('cloudBots.wait.checks', 'Waiting for checks')
    default:
      return null
  }
}

export function taskStateLabel(state: string, t: Translate): string {
  switch (state) {
    case 'planned':
    case 'ready':
      return t('cloudBots.task.planned', 'Planned')
    case 'dispatched':
      return t('cloudBots.task.dispatched', 'Starting')
    case 'running':
      return t('cloudBots.task.running', 'Running')
    case 'succeeded':
      return t('cloudBots.task.succeeded', 'Done')
    case 'no_code':
      return t('cloudBots.task.noCode', 'No code changes')
    case 'blocked':
      return t('cloudBots.task.blocked', 'Blocked')
    case 'failed':
      return t('cloudBots.task.failed', 'Failed')
    case 'cancelled':
      return t('cloudBots.task.cancelled', 'Cancelled')
    default:
      return t('cloudBots.task.unknown', 'Updating')
  }
}

export function botStateLabel(state: string, t: Translate): string {
  switch (state) {
    case 'draft':
      return t('cloudBots.bot.draft', 'Draft')
    case 'enabled':
      return t('cloudBots.bot.enabled', 'On')
    case 'paused':
      return t('cloudBots.bot.paused', 'Paused')
    case 'disabled':
      return t('cloudBots.bot.disabled', 'Off')
    default:
      return t('cloudBots.bot.unknown', 'Updating')
  }
}

export function mergeStateLabel(state: string, t: Translate): string {
  switch (state) {
    case 'pending':
    case 'submitting':
      return t('cloudBots.merge.pending', 'Merging when checks pass')
    case 'queued':
      return t('cloudBots.merge.queued', 'In the merge queue')
    case 'merged':
      return t('cloudBots.merge.merged', 'Merged')
    case 'blocked':
      return t('cloudBots.merge.blocked', 'Merge blocked')
    case 'head_changed':
      return t('cloudBots.merge.headChanged', 'New commits; merge paused')
    case 'disarming':
    case 'disarmed':
      return t('cloudBots.merge.disarmed', 'Merge cancelled')
    case 'expired':
      return t('cloudBots.merge.expired', 'Merge request expired')
    default:
      return t('cloudBots.merge.unknown', 'Checking the merge')
  }
}

type Capabilities = { capabilities: readonly string[] }

/** Follow-up needs `ask` and a run that is still going. */
export function canFollowUp(run: { phase: string; me: Capabilities }): boolean {
  return run.me.capabilities.includes('ask') && !isTerminalPhase(run.phase)
}

/** Stop needs `operate`, a live run and no stop already requested. */
export function canStop(run: { phase: string; me: Capabilities; stop?: unknown }): boolean {
  return run.me.capabilities.includes('operate') && !isTerminalPhase(run.phase) && !run.stop
}

/** Disarming a merge: `merge` or `operate` holders (the requester too, which the server checks). */
export function canCancelMerge(run: { me: Capabilities }): boolean {
  return run.me.capabilities.some(
    (capability) => capability === 'merge' || capability === 'operate'
  )
}

export type BoardSummary = {
  total: number
  done: number
  running: number
  waiting: number
  failed: number
  blocked: { taskKey: string; title: string; reason: string | null }[]
  workers: { active: number; queued: number; max: number }
  integration: { taskKey: string; state: string } | null
  pullRequestUrl: string | null
  merge: { state: string; blockers: string[] } | null
}

const DONE = new Set(['succeeded', 'no_code'])
const RUNNING = new Set(['dispatched', 'running'])
const FAILED = new Set(['failed', 'cancelled'])

/** The swarm board in a few numbers, for a read-only summary. */
export function summarizeBoard(board: RunBoard): BoardSummary {
  const count = (states: ReadonlySet<string>) =>
    board.tasks.filter((task) => states.has(task.state)).length
  const blocked = board.tasks.filter(
    (task) => task.state === 'blocked' || Boolean(task.blockedReason)
  )
  const done = count(DONE)
  const running = count(RUNNING)
  const failed = count(FAILED)
  return {
    total: board.tasks.length,
    done,
    running,
    failed,
    waiting: board.tasks.length - done - running - failed,
    blocked: blocked.map((task) => ({
      taskKey: task.taskKey,
      title: task.title,
      reason: task.blockedReason ?? null
    })),
    workers: {
      active: board.caps.active,
      queued: board.caps.queued,
      max: board.caps.maxConcurrentWorkers
    },
    integration: board.integration
      ? { taskKey: board.integration.taskKey, state: board.integration.state }
      : null,
    pullRequestUrl: board.publication?.prUrl ?? null,
    merge: board.merge
      ? { state: board.merge.state, blockers: board.merge.blockers.map((blocker) => blocker.name) }
      : null
  }
}

/** The authorized review surface: the newest pull request the server showed this reader. */
export function reviewLink(run: Pick<RunDetail, 'publications'>): string | null {
  const withUrl = run.publications.filter(
    (publication): publication is PublicationView & { prUrl: string } =>
      typeof publication.prUrl === 'string'
  )
  return withUrl.sort((a, b) => b.updatedAt - a.updatedAt)[0]?.prUrl ?? null
}

export type CloudBotsFailureState =
  | 'not_found'
  | 'forbidden'
  | 'desktop_only'
  | 'team_required'
  | 'signed_out'
  | 'offline'
  | 'failed'

/** A denied run and a missing one read the same: the server answers 404 for both. */
export function failureState(failure: CloudBotsGatewayFailure | null): CloudBotsFailureState {
  if (!failure) {
    return 'failed'
  }
  if (failure.desktopOnly) {
    return 'desktop_only'
  }
  switch (failure.code) {
    case 'not_found':
      return 'not_found'
    case 'forbidden':
    case 'capability_required':
    case 'not_member':
      return 'forbidden'
    case 'team_required':
      return 'team_required'
    case 'unauthenticated':
      return 'signed_out'
    case 'unreachable':
    case 'timeout':
    case 'unavailable':
    case 'rate_limited':
      return 'offline'
    default:
      return failure.status === 401 ? 'signed_out' : 'failed'
  }
}

export function failureMessage(state: CloudBotsFailureState, t: Translate): string {
  switch (state) {
    case 'not_found':
      return t(
        'cloudBots.failure.notFound',
        'You don’t have access to this run, or it no longer exists.'
      )
    case 'forbidden':
      return t('cloudBots.failure.forbidden', 'You don’t have permission to do that.')
    case 'desktop_only':
      return t('cloudBots.failure.desktopOnly', 'Do this in the Orca app.')
    case 'team_required':
      return t(
        'cloudBots.failure.teamRequired',
        'Cloud bots belong to a team. Switch to your team in Orca, then reconnect this phone.'
      )
    case 'signed_out':
      return t(
        'cloudBots.failure.signedOut',
        'This phone was signed out of Orca Cloud. Connect it again.'
      )
    case 'offline':
      return t('cloudBots.failure.offline', 'Couldn’t reach Orca Cloud. Try again.')
    case 'failed':
      return t('cloudBots.failure.failed', 'Something went wrong. Try again.')
  }
}

/** What the person may do with a bot, as the server computed it, in a few words. */
export function capabilityLine(capabilities: readonly string[], t: Translate): string {
  const words = capabilities.flatMap((capability) => {
    switch (capability) {
      case 'ask':
        return [t('cloudBots.can.ask', 'ask')]
      case 'inspect':
        return [t('cloudBots.can.inspect', 'see runs')]
      case 'operate':
        return [t('cloudBots.can.operate', 'stop runs')]
      case 'merge':
        return [t('cloudBots.can.merge', 'merge')]
      case 'approve':
        return [t('cloudBots.can.approve', 'approve')]
      case 'configure':
        return [t('cloudBots.can.configure', 'manage')]
      default:
        return []
    }
  })
  return words.length > 0
    ? t('cloudBots.can.line', 'You can {{actions}}', { actions: words.join(', ') })
    : t('cloudBots.can.none', 'View only')
}

/** Only an https pull request link leaves the app; anything else is not a review surface. */
export function safeReviewUrl(url: string | null): string | null {
  return url?.startsWith('https://') ? url : null
}

/**
 * The gap between board polls, or false to stop: only while the screen is on top and the run is
 * live, and never after a 403 or 404 (a DM or private-channel run's board is its creator's alone,
 * DESIGN 13.19; a lost grant reads the same).
 */
export function boardPollMs(state: {
  focused: boolean
  live: boolean
  /** The last poll's failure status, if it failed. */
  status?: number | null
}): number | false {
  const refused = state.status === 403 || state.status === 404
  return state.focused && state.live && !refused ? 1_000 : false
}
