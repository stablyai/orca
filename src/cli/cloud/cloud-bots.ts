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
  createCloudBotsGatewayClient,
  type CloudBotsGatewayClient,
  type CloudBotsGatewayFailure,
  type CloudBotsGatewayOp,
  type CloudBotsGatewayParams,
  type CloudBotsGatewayValue
} from '../../shared/cloud-bots-gateway/cloud-bots-gateway-client'
import {
  RUN_PHASES,
  TERMINAL_RUN_PHASES,
  type RunDetail
} from '../../shared/cloud-bots/cloud-bots-run-wire'
import { resolveCloudCredentials } from './cloud-credentials'
import { formatElapsed, printCloudResult } from './cloud-format'
import type { CloudHandlerDeps } from './cloud-operations'
import { cloudProgress, readCloudProgressMode } from './cloud-progress'
import {
  formatBot,
  formatBotList,
  formatReplies,
  formatRun,
  formatRunList,
  runPhaseLine
} from './cloud-bots-format'

const BOT_ID = /^cb_[0-9a-f]{24}$/
const RUN_ID = /^cbr_[0-9a-f]{24}$/
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/
const RUN_POLL_MS = 5000
const DEFAULT_WAIT_MS = 60 * 60_000
const LOGIN_STEP =
  'Create an Orca API key with Cloud bots access in the Orca Cloud console (Orca → Settings → API keys & connected apps), then run `orca cloud login`.'
/** A run stops being followed once it finishes or waits on a person. */
const SETTLED: ReadonlySet<string> = new Set([...TERMINAL_RUN_PHASES, 'needs_you', 'waiting_merge'])

type Gateway = {
  call<K extends CloudBotsGatewayOp>(
    op: K,
    params: CloudBotsGatewayParams<K>,
    options?: { requestId?: string }
  ): Promise<CloudBotsGatewayValue<K>>
}

/** A gateway failure in the CLI's words. Codes and the server's message stay in `error.data`. */
export function cloudBotsError(
  op: CloudBotsGatewayOp,
  failure: CloudBotsGatewayFailure,
  requestId?: string
): RuntimeClientError {
  const data = (nextSteps: string[], extra: Record<string, unknown> = {}) => ({
    code: failure.code,
    status: failure.status,
    ...(failure.message ? { serverMessage: failure.message } : {}),
    ...extra,
    nextSteps
  })
  switch (failure.code) {
    case 'invalid_params':
      return new RuntimeClientError(
        'invalid_argument',
        "That isn't a valid bot, run or message.",
        data([])
      )
    case 'unauthenticated':
      return new RuntimeClientError(
        'cloud_unauthorized',
        'Orca Cloud did not accept these credentials.',
        data([LOGIN_STEP])
      )
    case 'team_required':
      return new RuntimeClientError(
        'cloud_forbidden',
        'Cloud bots belong to a team. These credentials are for a personal account.',
        data([LOGIN_STEP])
      )
    case 'not_found':
      return op === 'listBots'
        ? new RuntimeClientError(
            'cloud_bots_unavailable',
            "Cloud bots aren't available for this team yet.",
            data([])
          )
        : new RuntimeClientError(
            'cloud_not_found',
            "No bot or run with that ID, or you don't have access to it.",
            data(['Run `orca cloud bots list` or `orca cloud bots runs` to see what you can use.'])
          )
    case 'forbidden':
      if (failure.scope) {
        return new RuntimeClientError(
          'cloud_forbidden',
          `This Orca API key is missing the ${failure.scope} scope.`,
          data([LOGIN_STEP], { scope: failure.scope })
        )
      }
      if (failure.desktopOnly) {
        return new RuntimeClientError(
          'cloud_bots_desktop_only',
          'Do this in the Orca app.',
          data([])
        )
      }
      return new RuntimeClientError(
        'cloud_forbidden',
        "You don't have access to do this for this bot.",
        data([])
      )
    case 'capability_required':
    case 'not_member':
      return new RuntimeClientError(
        'cloud_forbidden',
        "You don't have access to do this for this bot.",
        data(['Ask a team admin for access in the Orca app.'])
      )
    case 'bot_not_enabled':
      return new RuntimeClientError(
        'cloud_bots_not_enabled',
        "This bot isn't on. A team admin can turn it on in the Orca app.",
        data([])
      )
    case 'admission_closed':
    case 'capacity':
      return new RuntimeClientError(
        'cloud_bots_busy',
        "Cloud bots aren't taking new work right now. Nothing was sent.",
        data(['Try again in a few minutes.'])
      )
    case 'run_finished':
    case 'run_stopped':
      return new RuntimeClientError('cloud_conflict', 'This run has already ended.', data([]))
    case 'rate_limited':
      return new RuntimeClientError(
        'cloud_rate_limited',
        'Too many requests to Orca Cloud right now.',
        data(['Try again in a moment.'])
      )
    case 'unreachable':
    case 'timeout':
      return new RuntimeClientError(
        'cloud_unreachable',
        "Couldn't reach Orca Cloud.",
        data(
          requestId
            ? [
                `It may have gone through: rerun with --idempotency-key ${requestId} so a retry can't send it twice.`
              ]
            : ['Check your network and ORCA_CLOUD_API_URL, then try again.'],
          requestId ? { idempotencyKey: requestId } : {}
        )
      )
    default:
      return new RuntimeClientError(
        `cloud_bots_${failure.code.replace(/[^a-z0-9_]/g, '_')}`,
        failure.message ?? "Orca Cloud couldn't do that.",
        data([])
      )
  }
}

function gatewayFor(deps: CloudHandlerDeps): Gateway {
  const credentials = resolveCloudCredentials(deps.env, { fs: deps.fs, home: deps.home })
  const client: CloudBotsGatewayClient = createCloudBotsGatewayClient({
    baseUrl: credentials.apiUrl,
    token: () => credentials.token,
    newRequestId: () => randomUUID(),
    fetch: (input, init) => deps.fetch(String(input), init ?? {})
  })
  return {
    async call(op, params, options = {}) {
      const result = await client.call(op, params, options)
      if (!result.ok) {
        throw cloudBotsError(op, result.error, options.requestId)
      }
      return result.value
    }
  }
}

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
  while (!SETTLED.has(run.phase)) {
    if (deps.now() >= deadline) {
      throw new RuntimeClientError(
        'cloud_bots_wait_timeout',
        `The run is still ${runPhaseLine(run).toLowerCase()} after ${formatElapsed(options.timeoutMs)}. It keeps going in Orca Cloud.`,
        { run, nextSteps: [`Check later: orca cloud bots run ${runId}`] }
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
    'cloud bots run': async ({ flags, json }) => {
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
          () => `Sent. Run ${runId}.\nFollow it: orca cloud bots run ${runId}`
        )
        return
      }
      const progress = cloudProgress(readCloudProgressMode(flags, json), deps.now)
      const run = await followRun(api, deps, runId, {
        timeoutMs: timeoutSeconds !== undefined ? timeoutSeconds * 1000 : DEFAULT_WAIT_MS,
        progress
      })
      const { events } = await api.call('conversationEvents', { conversationId })
      const replies = formatReplies(events.filter((event) => event.runId === runId))
      if (run.phase === 'failed' || run.phase === 'stopped' || run.phase === 'delivery_failed') {
        throw new RuntimeClientError(
          `cloud_bots_run_${run.phase}`,
          `The run ended: ${runPhaseLine(run)}.`,
          {
            run,
            replies,
            nextSteps: [`See what happened: orca cloud bots run ${runId}`]
          }
        )
      }
      printCloudResult({ runId, conversationId, turnId, run, replies }, json, (value) =>
        [
          formatRun(value.run, deps.now()),
          ...(value.replies.length > 0 ? ['', ...value.replies] : [])
        ].join('\n')
      )
    }
  }
}
