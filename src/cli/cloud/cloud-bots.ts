// Private build only: `orca cloud bots list|show|runs|run|stop|ask`. Cloud bots live on the control
// plane; the CLI reaches them through Sandbox Control's gateway (/v1/team/cloud-bots/*) with the
// `orca cloud login` API key (scopes bots:read, bots:write), so it works with no Orca app running
// (DESIGN 4.5, 5.2). Creating, configuring and enabling a bot stays in the Orca app.
import { randomUUID } from 'node:crypto'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  RUN_PHASES,
  TERMINAL_RUN_PHASES,
  type RunDetail
} from '../../shared/cloud-bots/cloud-bots-run-wire'
import type { TranscriptEvent } from '../../shared/cloud-bots/cloud-bots-conversation-wire'
import { gatewayFor, type Gateway } from './cloud-bots-gateway'
import { formatElapsed, printCloudResult } from './cloud-format'
import type { CloudHandlerDeps } from './cloud-operations'
import { cloudProgress, readCloudProgressMode } from './cloud-progress'
import {
  formatBot,
  formatBotList,
  formatReplies,
  humanWaitHint,
  humanWaitOf,
  formatRun,
  formatRunList,
  runPhaseLine
} from './cloud-bots-format'

const BOT_ID = /^cb_[0-9a-f]{24}$/
const RUN_ID = /^cbr_[0-9a-f]{24}$/
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/
const RUN_POLL_MS = 5000
const DEFAULT_WAIT_MS = 60 * 60_000
/** A run stops being followed once it ends or waits on a person (review, merge, an answer, a blocker). */
const settled = (run: RunDetail) => TERMINAL.has(run.phase) || humanWaitOf(run) !== null
const TERMINAL: ReadonlySet<string> = new Set(TERMINAL_RUN_PHASES)
/** Events pages read for `ask --wait` replies; a conversation longer than this is cut, never looped. */
const MAX_EVENT_PAGES = 20

async function resolveBotId(api: Gateway, selector: string): Promise<string> {
  if (BOT_ID.test(selector)) {
    return selector
  }
  const { bots } = await api.call('listBots', {})
  const matches = bots.filter((bot) => bot.name === selector)
  if (matches.length === 1) {
    return matches[0].botId
  }
  if (matches.length === 0) {
    throw new RuntimeClientError(
      'cloud_not_found',
      `No cloud bot named "${selector}" that you can use.`,
      {
        nextSteps: ['Run `orca cloud bots list` and pass the bot id (cb_…).']
      }
    )
  }
  throw new RuntimeClientError(
    'selector_ambiguous',
    `${matches.length} bots are named "${selector}". Pass the id instead.`,
    {
      choices: matches.map((bot) => ({ id: bot.botId, name: bot.name }))
    }
  )
}

function runIdFlag(flags: Map<string, string | boolean>, name: string): string {
  const value = getRequiredStringFlag(flags, name)
  if (!RUN_ID.test(value)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--${name} must be a run id (cbr_…) from \`orca cloud bots runs\`.`,
      { field: name }
    )
  }
  return value
}

function requestIdFlag(flags: Map<string, string | boolean>): string {
  const value = getOptionalStringFlag(flags, 'idempotency-key')
  if (value === undefined) {
    return randomUUID()
  }
  if (!REQUEST_ID.test(value)) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--idempotency-key must be 8-64 letters, digits, - or _.',
      { field: 'idempotency-key' }
    )
  }
  return value
}

async function followRun(
  api: Gateway,
  deps: CloudHandlerDeps,
  runId: string,
  options: { timeoutMs: number; progress: ReturnType<typeof cloudProgress> }
): Promise<RunDetail> {
  const deadline = deps.now() + options.timeoutMs
  let run = await api.call('getRun', { runId })
  options.progress.phase(run.phase, runPhaseLine(run), { runId })
  while (!settled(run)) {
    if (deps.now() >= deadline) {
      throw new RuntimeClientError(
        'cloud_bots_wait_timeout',
        `The run is still ${runPhaseLine(run).toLowerCase()} after ${formatElapsed(options.timeoutMs)}. It keeps going in Orca Cloud.`,
        { run, nextSteps: [`Check later: orca cloud bots inspect ${runId}`] }
      )
    }
    await deps.sleep(RUN_POLL_MS)
    const previous = runPhaseLine(run)
    run = await api.call('getRun', { runId })
    if (runPhaseLine(run) !== previous) {
      options.progress.phase(run.phase, runPhaseLine(run), { runId })
    }
  }
  return run
}

/** The run's transcript events, every page (`next` until no more), within MAX_EVENT_PAGES. */
async function runEvents(api: Gateway, conversationId: string, runId: string) {
  const events: TranscriptEvent[] = []
  let after = 0
  for (let page = 0; page < MAX_EVENT_PAGES; page++) {
    const answer = await api.call('conversationEvents', { conversationId, after })
    events.push(...answer.events)
    if (answer.events.length === 0 || answer.next <= after) {
      break
    }
    after = answer.next
  }
  return events.filter((event) => event.runId === runId)
}

export function createCloudBotsHandlers(
  getDeps: () => CloudHandlerDeps
): Record<string, CommandHandler> {
  return {
    'cloud bots list': async ({ json }) => {
      const result = await gatewayFor(getDeps()).call('listBots', {})
      printCloudResult(result, json, formatBotList)
    },
    'cloud bots show': async ({ flags, json }) => {
      const api = gatewayFor(getDeps())
      const botId = await resolveBotId(api, getRequiredStringFlag(flags, 'bot'))
      printCloudResult(await api.call('getBot', { botId }), json, formatBot)
    },
    'cloud bots runs': async ({ flags, json }) => {
      const deps = getDeps()
      const api = gatewayFor(deps)
      const bot = getOptionalStringFlag(flags, 'bot')
      const phase = getOptionalStringFlag(flags, 'phase')
      if (phase !== undefined && !RUN_PHASES.some((known) => known === phase)) {
        throw new RuntimeClientError(
          'invalid_argument',
          `--phase must be one of: ${RUN_PHASES.join(', ')}`,
          { field: 'phase' }
        )
      }
      const before = getOptionalNonNegativeIntegerFlag(flags, 'before')
      const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
      const result = await api.call('listRuns', {
        ...(bot ? { botId: await resolveBotId(api, bot) } : {}),
        ...(phase ? { phase } : {}),
        ...(flags.get('needs-me') === true ? { needsMe: true } : {}),
        ...(before !== undefined ? { before } : {}),
        ...(limit !== undefined ? { limit: Math.min(limit, 100) } : {})
      })
      printCloudResult(result, json, (value) => formatRunList(value, deps.now()))
    },
    'cloud bots inspect': async ({ flags, json }) => {
      const deps = getDeps()
      const run = await gatewayFor(deps).call('getRun', { runId: runIdFlag(flags, 'run') })
      printCloudResult(run, json, (value) => formatRun(value, deps.now()))
    },
    'cloud bots stop': async ({ flags, json }) => {
      const runId = runIdFlag(flags, 'run')
      const requestId = requestIdFlag(flags)
      const result = await gatewayFor(getDeps()).call('stopRun', { runId }, { requestId })
      printCloudResult(
        result,
        json,
        (value) =>
          `${runPhaseLine(value.run)}: stopping ${value.run.runId}. Work already pushed stays on its branch.`
      )
    },
    'cloud bots ask': async ({ flags, json }) => {
      const deps = getDeps()
      const api = gatewayFor(deps)
      const text = getRequiredStringFlag(flags, 'text')
      const wait = flags.get('wait') === true
      const timeoutSeconds = getOptionalPositiveIntegerFlag(flags, 'timeout')
      if (timeoutSeconds !== undefined && !wait) {
        throw new RuntimeClientError('invalid_argument', '--timeout needs --wait.', {
          field: 'timeout'
        })
      }
      const botSelector = getOptionalStringFlag(flags, 'bot')
      const followUp = flags.has('run') ? runIdFlag(flags, 'run') : undefined
      if ((botSelector === undefined) === (followUp === undefined)) {
        throw new RuntimeClientError(
          'invalid_argument',
          'Pass a bot to start a run, or --run <run> to follow up in one.',
          { field: 'bot' }
        )
      }
      if (flags.get('no-pr') === true && followUp) {
        throw new RuntimeClientError(
          'invalid_argument',
          '--no-pr applies only when starting a run.',
          { field: 'no-pr' }
        )
      }
      const requestId = requestIdFlag(flags)
      let runId: string
      let conversationId: string
      let turnId: string | null
      if (followUp) {
        const run = await api.call('getRun', { runId: followUp })
        const posted = await api.call(
          'postMessage',
          { conversationId: run.conversationId, text },
          { requestId }
        )
        runId = run.runId
        conversationId = run.conversationId
        turnId = posted.turnId
      } else {
        const botId = await resolveBotId(api, botSelector!)
        const started = await api.call(
          'startConversation',
          { botId, text, ...(flags.get('no-pr') === true ? { publish: 'off' as const } : {}) },
          { requestId }
        )
        runId = started.runId
        conversationId = started.conversationId
        turnId = started.turnId
      }
      if (!wait) {
        printCloudResult(
          { runId, conversationId, turnId },
          json,
          () => `Sent. Run ${runId}.\nFollow it: orca cloud bots inspect ${runId}`
        )
        return
      }
      const progress = cloudProgress(readCloudProgressMode(flags, json), deps.now)
      const run = await followRun(api, deps, runId, {
        timeoutMs: timeoutSeconds !== undefined ? timeoutSeconds * 1000 : DEFAULT_WAIT_MS,
        progress
      })
      const replies = formatReplies(await runEvents(api, conversationId, runId))
      if (run.phase === 'failed' || run.phase === 'stopped' || run.phase === 'delivery_failed') {
        throw new RuntimeClientError(
          `cloud_bots_run_${run.phase}`,
          `The run ended: ${runPhaseLine(run)}.`,
          {
            run,
            replies,
            nextSteps: [`See what happened: orca cloud bots inspect ${runId}`]
          }
        )
      }
      const waitingOn = humanWaitOf(run)
      printCloudResult({ runId, conversationId, turnId, run, replies, waitingOn }, json, (value) =>
        [
          formatRun(value.run, deps.now()),
          ...(value.replies.length > 0 ? ['', ...value.replies] : []),
          ...(value.waitingOn ? ['', ...humanWaitHint(value.run)] : [])
        ].join('\n')
      )
    }
  }
}
