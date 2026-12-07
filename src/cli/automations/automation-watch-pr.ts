// `automations watch-pr`: one wait on everything that can need a pull request's next step, written
// as the `automations create` flags it stands for.
import {
  getOptionalStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { REPEATED_FLAG_SEPARATOR } from '../arguments/args'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { WAIT_MAX_DEADLINE_MS } from '../../shared/automation-once'
import type { Automation } from '../../shared/automations/automation-definition'
import { hasAutomationSchedule } from '../../shared/automation-event-triggers'
import { parseGitHubPrRefOrLink } from '../../shared/bots/bot-items'
import { findBot } from '../bots/bot'
import type { AutomationListPayload } from './automation-format'

type Flags = Map<string, string | boolean>

/** Without --by or --for, a watch wakes this long after it is made, whatever has happened. */
export const WATCH_PR_DEFAULT_MS = 2 * 60 * 60 * 1000

/** What a watch hears besides CI. */
const WATCH_PR_EVENTS = [
  'pr_conflicted',
  'pr_merged',
  'pr_closed',
  'review',
  'review_comment',
  'comment'
] as const

/** CI's result: one ci_finished where the host's Orca Cloud sends it, else passed and failed (the
 *  deadline still catches what neither hears, such as a cancelled check on an older cloud). */
function ciEvents(ciFinished: boolean): readonly string[] {
  return ciFinished ? ['ci_finished'] : ['ci_passed', 'ci_failed']
}

/** Named here too, since a caller's prompt may not say which pull request it is. */
const deadlineLine = (pr: string) =>
  `If Orca says the deadline came first, no event came in time: read ${pr} fresh with gh (state, mergeable, checks) before acting.`

export function parseWatchedPr(raw: string): string {
  const pr = parseGitHubPrRefOrLink(raw)
  if (!pr) {
    throw new RuntimeClientError(
      'invalid_argument',
      'watch-pr takes one pull request: owner/repo#123 or its https://github.com/owner/repo/pull/123 link'
    )
  }
  return pr
}

/** Milliseconds in "45m", "2h" or "1h30m", up to a wait's furthest deadline. */
export function parseWatchDuration(raw: string): number {
  const match = /^(?:(\d+)h)?(?:(\d+)m)?$/i.exec(raw.trim())
  const ms = (Number(match?.[1] ?? 0) * 60 + Number(match?.[2] ?? 0)) * 60 * 1000
  if (!match || !Number.isFinite(ms) || ms <= 0 || ms > WAIT_MAX_DEADLINE_MS) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--for takes a length like 45m, 2h or 1h30m, up to a year'
    )
  }
  return ms
}

/** The ISO deadline: --by as given, now plus --for, or now plus the default. */
function watchDeadline(flags: Flags, now: number): string {
  const by = getPresentStringFlag(flags, 'by')
  const length = getPresentStringFlag(flags, 'for')
  if (by !== undefined && length !== undefined) {
    throw new RuntimeClientError('invalid_argument', 'Use --by or --for, not both')
  }
  if (by !== undefined) {
    return by
  }
  const ms = length === undefined ? WATCH_PR_DEFAULT_MS : parseWatchDuration(length)
  return new Date(now + ms).toISOString()
}

/** The create flags a watch stands for: a --once wait with a deadline on each of its events.
 *  ciFinished: the bot's Orca Cloud sends github.ci_finished. */
export function watchPrCreateFlags(flags: Flags, now: number, ciFinished: boolean): Flags {
  const pr = parseWatchedPr(getRequiredStringFlag(flags, 'pr'))
  const asked = getPresentStringFlag(flags, 'prompt')
  // The default already reads it fresh, so only a caller's own prompt gets the deadline line.
  const prompt = asked
    ? `${asked}\n\n${deadlineLine(pr)}`
    : `Pull request ${pr}: whether an event or the deadline woke you, read it fresh with gh (state, mergeable, checks, unresolved review threads), then say what it needs next.`
  const created = new Map(flags)
  for (const own of ['pr', 'for']) {
    created.delete(own)
  }
  created.set('name', getPresentStringFlag(flags, 'name') ?? `PR ${pr}`)
  created.set('prompt', prompt)
  created.set(
    'on',
    [...ciEvents(ciFinished), ...WATCH_PR_EVENTS]
      .map((event) => `github.${event} subject=${pr}`)
      .join(REPEATED_FLAG_SEPARATOR)
  )
  created.set('once', true)
  created.set('by', watchDeadline(flags, now))
  return created
}

const STOP_CONFLICTS = [
  'by',
  'for',
  'prompt',
  'name',
  'agent',
  'model',
  'effort',
  'runs-in',
  'results-to'
] as const
const LIFECYCLE = new Set([
  'ci_failed',
  'ci_passed',
  'ci_finished',
  'pr_conflicted',
  'pr_merged',
  'pr_closed'
])

export type WatchPrStopResult = {
  pr: string
  botId: string
  botName: string
  removedAutomations: string[]
  stoppedPersistentWatch: boolean
  persistentWatchStopUnsupported?: boolean
}

export function isMatchingWatchPrAutomation(
  a: Pick<Automation, 'bot' | 'on' | 'dtstart' | 'once'>,
  botId: string,
  pr: string
): boolean {
  if (a.bot?.botId !== botId || hasAutomationSchedule(a) || !a.once || !a.on?.length) {
    return false
  }
  const target = pr.toLowerCase()
  const subj = (t: (typeof a.on)[number]) =>
    t.source === 'github' && t.subject
      ? (parseGitHubPrRefOrLink(t.names?.[t.subject] ?? t.subject)?.toLowerCase() ?? null)
      : null
  return a.on.every((t) => subj(t) === target) && a.on.some((t) => LIFECYCLE.has(t.event))
}

const formatWatchPrStopped = (r: WatchPrStopResult): string => {
  const parts = [
    r.removedAutomations.length
      ? `removed ${r.removedAutomations.length} wait${r.removedAutomations.length === 1 ? '' : 's'}`
      : '',
    r.stoppedPersistentWatch ? 'paused persistent PR watch' : ''
  ].filter(Boolean)
  if (r.persistentWatchStopUnsupported) {
    const suffix = 'Host does not support stopping persistent PR watches; update host to stop it.'
    return parts.length
      ? `Stopped explicit waits on ${r.pr} for ${r.botName} (${parts.join(', ')}). ${suffix}`
      : `Could not confirm persistent PR watch on ${r.pr} for ${r.botName}. ${suffix}`
  }
  return parts.length
    ? `Stopped watching ${r.pr} for ${r.botName} (${parts.join(', ')}).`
    : `No active watch on ${r.pr} for ${r.botName}.`
}

export async function runWatchPrCommand(
  context: HandlerContext,
  createHandler: CommandHandler
): Promise<void> {
  const selector = getOptionalStringFlag(context.flags, 'bot')
  if (!selector) {
    throw new RuntimeClientError('invalid_argument', 'watch-pr needs --bot <name>')
  }
  const rawStop = context.flags.get('stop')
  const isStop = rawStop === true || rawStop === 'true'
  if (!isStop && rawStop !== undefined && rawStop !== false && rawStop !== 'false') {
    throw new RuntimeClientError('invalid_argument', '--stop takes no value')
  }
  if (!isStop) {
    const { githubCiFinished } = await findBot(context.client, selector)
    return createHandler({
      ...context,
      flags: watchPrCreateFlags(context.flags, Date.now(), githubCiFinished === true)
    })
  }
  const conflict = STOP_CONFLICTS.find((flag) => context.flags.has(flag))
  if (conflict) {
    throw new RuntimeClientError('invalid_argument', `--stop cannot be combined with --${conflict}`)
  }
  const pr = parseWatchedPr(getRequiredStringFlag(context.flags, 'pr'))
  const bot = await findBot(context.client, selector)
  const listed = await context.client.call<AutomationListPayload>('automation.list')
  const removedAutomations: string[] = []
  for (const a of listed.result.automations) {
    if (!isMatchingWatchPrAutomation(a, bot.id, pr)) {
      continue
    }
    const ok = await context.client
      .call('automation.delete', { id: a.id })
      .then(() => true)
      .catch((error: unknown) => {
        if (error instanceof RuntimeClientError && error.code === 'not_found') {
          return false
        }
        throw error
      })
    if (ok) {
      removedAutomations.push(a.id)
    }
  }
  let persistentWatchStopUnsupported = false
  const stoppedPersistentWatch = await context.client
    .call<{ stopped: boolean }>('bots.prWatch.stop', { botId: bot.id, pr })
    .then((res) => res.result.stopped === true)
    .catch((error: unknown) => {
      if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
        persistentWatchStopUnsupported = true
        return false
      }
      throw error
    })
  printResult(
    {
      ...listed,
      result: {
        pr,
        botId: bot.id,
        botName: bot.name,
        removedAutomations,
        stoppedPersistentWatch,
        ...(persistentWatchStopUnsupported ? { persistentWatchStopUnsupported: true } : {})
      }
    },
    context.json,
    formatWatchPrStopped
  )
}
