// Private build only: human output of `orca cloud bots …`. States use the desktop's words for run
// phases and task states; ids, codes and every field stay in --json.
import type { BotSummary, GetBotResponse } from '../../shared/cloud-bots/cloud-bots-wire'
import type {
  RunDetail,
  RunSummary,
  TaskView,
  WorkspaceView
} from '../../shared/cloud-bots/cloud-bots-run-wire'
import type { TranscriptEvent } from '../../shared/cloud-bots/cloud-bots-conversation-wire'
import { harnessLine } from '../../shared/cloud-bots-gateway/cloud-bots-harness'
import { ago, formatElapsed, table } from './cloud-format'

const PHASE_LABELS: Readonly<Record<string, string>> = {
  queued: 'Queued',
  provisioning: 'Starting',
  working: 'Working',
  waiting_capacity: 'Waiting',
  waiting_host: 'Waiting for your computer',
  needs_you: 'Needs you',
  publishing: 'Opening PR',
  waiting_review: 'Waiting for review',
  waiting_merge: 'Waiting to merge',
  finished: 'Finished',
  failed: 'Failed',
  stopped: 'Stopped',
  delivery_failed: 'Reply not delivered'
}

const TASK_LABELS: Readonly<Record<string, string>> = {
  planned: 'Planned',
  ready: 'Planned',
  dispatched: 'Starting',
  running: 'Running',
  succeeded: 'Done',
  no_code: 'No code changes',
  blocked: 'Blocked',
  failed: 'Failed',
  cancelled: 'Cancelled'
}

const WAIT_REASONS: Readonly<Record<string, string>> = {
  capacity: 'waiting for a free worker',
  budget: 'waiting on the team budget',
  question: 'a question for you',
  review: 'waiting for review',
  no_reviewer: 'no reviewer available',
  blocker: 'blocked',
  host: 'waiting for your computer',
  agent_login_needed: 'needs a new agent login',
  checks: 'waiting for checks'
}

const BOT_STATES: Readonly<Record<string, string>> = {
  draft: 'Draft',
  enabled: 'On',
  paused: 'Paused',
  disabled: 'Off',
  deleted: 'Deleted'
}

export const runPhaseLabel = (phase: string): string => PHASE_LABELS[phase] ?? 'Updating'
export const taskStateLabel = (state: string): string => TASK_LABELS[state] ?? 'Updating'

function waitReasonLabel(reason: string | null | undefined): string | null {
  if (!reason || reason === 'unknown') {
    return null
  }
  if (reason.startsWith('task:')) {
    return `waiting on task ${reason.slice(5)}`
  }
  return WAIT_REASONS[reason] ?? null
}

export function runPhaseLine(run: Pick<RunSummary, 'phase' | 'waitReason'>): string {
  const reason = waitReasonLabel(run.waitReason)
  return reason ? `${runPhaseLabel(run.phase)} (${reason})` : runPhaseLabel(run.phase)
}

const can = (capabilities: readonly string[]) =>
  capabilities.filter((capability) => capability !== 'unknown').join(', ') || '-'

export function formatBotList(value: { bots: BotSummary[] }): string {
  if (value.bots.length === 0) {
    return 'No cloud bots you can use. A team admin sets them up in the Orca app.'
  }
  return table(
    ['ID', 'NAME', 'STATE', 'YOU CAN'],
    value.bots.map((bot) => [
      bot.botId,
      bot.name,
      BOT_STATES[bot.state] ?? 'Updating',
      can(bot.me.capabilities)
    ])
  )
}

export function formatBot(value: GetBotResponse): string {
  const { bot } = value
  const reach = value.effective.reach.map((entry) => entry.label)
  const lines = [
    `${bot.name} (${bot.botId})`,
    `State: ${BOT_STATES[bot.state] ?? 'Updating'}`,
    `Runs on: Orca Cloud`,
    `Agent: ${harnessLine(value.policy.harness)}`,
    ...(reach.length > 0 ? [`Reach it in: ${reach.join(', ')}`] : []),
    `You can: ${can(value.me.capabilities)}`
  ]
  if (value.me.capabilities.includes('ask')) {
    lines.push('', `Ask it: orca cloud bots ask ${bot.botId} --text "<what to do>"`)
  }
  return lines.join('\n')
}

export function formatRunList(
  value: { runs: RunSummary[]; nextBefore: number | null },
  now: number
): string {
  if (value.runs.length === 0) {
    return 'No runs.'
  }
  const rows = table(
    ['RUN', 'BOT', 'STATE', 'TITLE', 'UPDATED'],
    value.runs.map((run) => [
      run.runId,
      run.botName ?? run.botId,
      `${runPhaseLabel(run.phase)}${run.needsMe ? ' *' : ''}`,
      run.title ?? run.repoFullName,
      ago(run.updatedAt, now)
    ])
  )
  const notes = [
    ...(value.runs.some((run) => run.needsMe) ? ['* waiting on you'] : []),
    ...(value.nextBefore !== null ? [`More: add --before ${value.nextBefore}`] : [])
  ]
  return notes.length > 0 ? `${rows}\n\n${notes.join('\n')}` : rows
}

function taskLine(task: TaskView): string {
  const tests = task.result?.tests
    ? task.result.tests.passed
      ? ', checks passed'
      : ', checks failed'
    : ''
  const after = task.dependsOn.length > 0 ? ` after ${task.dependsOn.join(', ')}` : ''
  return `  ${task.taskKey}: ${taskStateLabel(task.state)}${tests}${after} - ${task.title}`
}

function workspaceLine(workspace: WorkspaceView): string {
  const writer =
    workspace.writer.holder === 'human'
      ? `taken over by ${workspace.writer.userId ?? 'a teammate'}`
      : workspace.writer.holder === 'bot'
        ? 'the bot is writing'
        : 'idle'
  const takeover = workspace.takeoverState === 'fencing' ? ', handing over' : ''
  const kept =
    workspace.retention.intent === 'keep_asleep'
      ? 'kept asleep'
      : workspace.retention.intent === 'reconstructable'
        ? 'rebuilt from its commit when needed'
        : 'deleted after the run'
  return `  ${workspace.taskKey}: ${workspace.workspaceId} on ${workspace.workRef.replace(/^refs\/heads\//, '')} (${writer}${takeover}; ${kept})`
}

export function formatRun(run: RunDetail, now: number): string {
  const lines = [
    `${run.title ?? run.repoFullName}: ${runPhaseLine(run)} (${run.runId})`,
    `Bot: ${run.botName ?? run.botId}`,
    `Repo: ${run.repoFullName} at ${run.baseRef}${run.baseSha ? ` (${run.baseSha.slice(0, 12)})` : ''}`,
    `Started ${ago(run.createdAt, now)}${run.finishedAt ? `, took ${formatElapsed(run.finishedAt - run.createdAt)}` : ''}`
  ]
  if (run.outcomeSummary) {
    lines.push('', run.outcomeSummary)
  }
  if (run.tasks.length > 0) {
    lines.push('', 'Tasks:', ...run.tasks.map(taskLine))
  }
  if (run.workspaces.length > 0) {
    lines.push('', 'Worktrees:', ...run.workspaces.map(workspaceLine))
  }
  const prs = run.publications.filter((publication) => publication.prUrl)
  if (prs.length > 0) {
    lines.push(
      '',
      'Pull requests:',
      ...prs.map((publication) => `  ${publication.taskKey}: ${publication.prUrl}`)
    )
  }
  if (run.payer?.kind === 'agent_login') {
    lines.push(
      '',
      `Model: ${run.payer.holderName ?? run.payer.holderUserId ?? 'a teammate'}'s ${run.payer.agent ?? 'agent'} login`
    )
  }
  if (run.stop) {
    lines.push(`Stop requested ${ago(run.stop.requestedAt, now)}.`)
  }
  const capabilities = run.me.capabilities
  const next: string[] = []
  if (capabilities.includes('ask') && !run.finishedAt) {
    next.push(`Follow up: orca cloud bots ask --run ${run.runId} --text "<message>"`)
  }
  if (capabilities.includes('operate') && !run.finishedAt && !run.stop) {
    next.push(`Stop it: orca cloud bots stop ${run.runId}`)
  }
  if (next.length > 0) {
    lines.push('', ...next)
  }
  return lines.join('\n')
}

/** The bot's replies, for `ask --wait`: plain text the server rendered, never HTML. */
export function formatReplies(events: readonly TranscriptEvent[]): string[] {
  return events
    .filter((event) => event.kind === 'reply' || event.kind === 'question')
    .map((event) => (event.kind === 'question' ? `Question: ${event.body}` : event.body))
}

/** What a run waits on a person for, or null while it can move on its own (or has ended). */
export type HumanWait =
  | 'review'
  | 'merge'
  | 'answer'
  | 'blocked'
  | 'agent_login'
  | 'computer'
  | 'you'

const HUMAN_WAIT_REASONS: Readonly<Record<string, HumanWait>> = {
  question: 'answer',
  review: 'review',
  no_reviewer: 'review',
  blocker: 'blocked',
  agent_login_needed: 'agent_login',
  host: 'computer'
}

export function humanWaitOf(run: Pick<RunSummary, 'phase' | 'waitReason'>): HumanWait | null {
  if (run.phase === 'waiting_review') {
    return 'review'
  }
  if (run.phase === 'waiting_merge') {
    return 'merge'
  }
  if (run.phase === 'waiting_host') {
    return 'computer'
  }
  const byReason = run.waitReason ? HUMAN_WAIT_REASONS[run.waitReason] : undefined
  if (byReason) {
    return byReason
  }
  return run.phase === 'needs_you' ? 'you' : null
}

/** The next step for a run that waits on a person (`ask --wait` stops there, DESIGN 4.5). */
export function humanWaitHint(
  run: Pick<RunDetail, 'runId' | 'phase' | 'waitReason' | 'publications'>
): string[] {
  const pr = run.publications.find((publication) => publication.prUrl)?.prUrl
  switch (humanWaitOf(run)) {
    case 'review':
      return [
        pr ? `The pull request waits for review: ${pr}` : 'It waits for review in the Orca app.'
      ]
    case 'merge':
      return [
        'It merges once the required checks pass. Cancel the merge in the Orca app or on your phone.'
      ]
    case 'answer':
      return ['The bot has a question. Answer it in the Orca app or on your phone.']
    case 'blocked':
      return [`The bot is blocked. See why: orca cloud bots inspect ${run.runId}`]
    case 'agent_login':
      return ['The bot needs a new agent login. Its holder renews it in the Orca app.']
    case 'computer':
      return ['It waits for your computer to come online.']
    case 'you':
      return ['It waits on you. Open it in the Orca app or on your phone.']
    case null:
      return []
  }
}
