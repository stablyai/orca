// `orca bot tools`: a bot's own tools (MCP servers) beside the ones it gets from its owner's agent.
import { createInterface } from 'node:readline'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import { BOTS_TOOLS_OWNED_SIGN_IN_RUNTIME_CAPABILITY } from '../../shared/bot-runtime-capabilities'
import type { BotOwnTool, BotToolProblem, BotTools } from '../../shared/bot-tools'
import { formatAgentTypeLabel } from '../../shared/agent-status/presentation/agent-type-label'
import {
  botToolSignInFailureWords,
  botToolSignInPastedQuery,
  type BotToolSignInAttemptView
} from '../../shared/bot-tool-sign-in'
import type { HostAccountSignInPhase } from '../../shared/agent-accounts/host-account-sign-in-types'
import { errorMessage } from '../../shared/errors/error-message'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import {
  getPresentNonBlankStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import { type AuthInterruptSource, processInterrupts } from '../accounts/auth-interrupts'
import { callBots, findBot } from './bot-client'
import { assertHostCapability, driveHostSignInAs } from '../accounts/host-sign-in-driver'

/** Without `authorizationUrl` when the host opened the browser itself. */
type ConnectOutput = { authorizationUrl?: string | null; attemptId?: string }

const INHERITED_CONFIG_AGENTS: ReadonlySet<string> = new Set([
  'claude',
  'codex',
  'opencode',
  'opencode2',
  'gemini',
  'copilot',
  'pi',
  'grok',
  'cursor',
  'droid',
  'amp',
  'antigravity'
])

async function target(context: Pick<HandlerContext, 'flags' | 'client'>) {
  const selector = getPresentStringFlag(context.flags, 'bot')
  return {
    ...callerChat(),
    ...(selector ? { botId: (await findBot(context.client, selector)).id } : {})
  }
}

const problemText = (problem: BotToolProblem, connect: string): string =>
  problem.kind === 'sign-in'
    ? `needs sign-in: \`${connect}\``
    : problem.kind === 'unconfirmed'
      ? 'native connection not confirmed'
      : `won't start${problem.detail ? `: ${problem.detail}` : ''}`

// Bots name their agent as the product does.
const botAgentName = (agent: BotTools['agent']): string =>
  agent === 'claude' ? 'Claude Code' : formatAgentTypeLabel(agent)

export function formatBotTools(
  tools: BotTools,
  problems: Readonly<Record<string, BotToolProblem>>,
  flags: HandlerContext['flags']
): string {
  const own = tools.own.map((tool: BotOwnTool) => {
    const problem = problems[tool.name]
    return `${tool.name}  ${tool.detail}${problem ? `  (${problemText(problem, connectCommand(flags, tool.name))})` : ''}`
  })
  // Show the inherited line whenever Orca reads it.
  const showInherited = tools.inherited.length > 0 || INHERITED_CONFIG_AGENTS.has(tools.agent)
  return [
    ...(own.length > 0 ? own : ['No tools of its own yet.']),
    ...(showInherited
      ? [
          `${tools.inherited.length} more from your ${botAgentName(tools.agent)}${
            tools.inherited.length > 0
              ? `: ${tools.inherited.map((tool) => tool.name).join(', ')}`
              : ''
          }`
        ]
      : []),
    // Undefined is an older host that doesn't report the switch.
    ...(tools.hostMcpServers === false
      ? [
          "Your MCP servers: off. Host MCP servers reach this bot only when it's on (Bot settings › Tools)."
        ]
      : [])
  ].join('\n')
}

type HostSignIn = {
  flowId: string
  revision: number
  phase: HostAccountSignInPhase
  error?: string
  view: BotToolSignInAttemptView
}

/** The host's attempt in the driver's words; a failure is said as the host would. */
function hostSignIn(view: BotToolSignInAttemptView, host: string): HostSignIn {
  const phase: HostAccountSignInPhase =
    view.state === 'done'
      ? 'signedIn'
      : view.state === 'failed'
        ? view.code === 'cancelled'
          ? 'cancelled'
          : 'failed'
        : 'waiting'
  return {
    flowId: view.flowId,
    revision: view.revision,
    phase,
    ...(view.state === 'failed' ? { error: botToolSignInFailureWords(view, host) } : {}),
    view
  }
}

/** Sends the first pasted address that is this sign-in's; a refused one prints why and keeps listening. */
function relayPastedAddresses(
  ctx: HandlerContext,
  waiting: Extract<BotToolSignInAttemptView, { state: 'waiting' }>,
  input: NodeJS.ReadableStream
): () => void {
  if (!input.readable) {
    return () => {}
  }
  const lines = createInterface({ input, terminal: false })
  let sent = false
  lines.on('line', (line) => {
    if (sent || !line.trim()) {
      return
    }
    const query = botToolSignInPastedQuery(line, waiting)
    if (query === null) {
      process.stderr.write(
        'That address isn’t from this sign-in. Paste the address you landed on.\n'
      )
      return
    }
    sent = true
    process.stderr.write('Finishing sign-in…\n')
    void ctx.client
      .call('bots.tools.signIn.finish', { flowId: waiting.flowId, query })
      .catch((error: unknown) => {
        sent = false
        process.stderr.write(`${errorMessage(error)}\n`)
      })
  })
  return () => lines.close()
}

/**
 * Signs a paired server's bot in to an app Orca signs in to: the server runs it, this terminal shows
 * the page, and the address the browser lands on is pasted back here.
 */
export async function runRemoteBotToolSignIn(
  ctx: HandlerContext,
  target: { botId?: string },
  name: string,
  interrupts: AuthInterruptSource = processInterrupts,
  input: NodeJS.ReadableStream = process.stdin
): Promise<void> {
  const status = await ctx.client.call('status.get')
  const host = status.result.machineName ?? 'the server'
  await assertHostCapability(
    ctx,
    BOTS_TOOLS_OWNED_SIGN_IN_RUNTIME_CAPABILITY,
    `Update Orca on ${host} to sign in to apps.`
  )
  const started = await ctx.client.call('bots.tools.signIn.start', {
    ...target,
    name,
    mode: 'paste'
  })
  const done = await driveHostSignInAs(ctx, {
    flow: hostSignIn(started.result, host),
    read: (answer: BotToolSignInAttemptView) => hostSignIn(answer, host),
    methods: { wait: 'bots.tools.signIn.wait', cancel: 'bots.tools.signIn.cancel' },
    interrupts,
    onWaiting: async ({ view }) => {
      if (view.state !== 'waiting') {
        return
      }
      process.stderr.write(
        [
          `Open this page in a browser on any device and sign in to ${name}:`,
          '',
          `  ${view.authorizationUrl}`,
          '',
          'Then paste the address you landed on here.',
          'Waiting… (Ctrl+C to cancel)',
          ''
        ].join('\n')
      )
      return relayPastedAddresses(ctx, view, input)
    },
    interrupted: {
      finished: `Interrupted, but ${name} had already signed in. See it with \`${toolsCommand(ctx.flags)}\`.`,
      unconfirmed: `Interrupted, and ${host} didn't confirm the sign-in stopped. Run \`${toolsCommand(ctx.flags)}\` to check.`
    }
  })
  if (done.phase !== 'signedIn') {
    throw new RuntimeClientError(
      'sign_in_failed',
      done.error ?? (done.phase === 'cancelled' ? 'The sign-in was cancelled.' : 'Sign-in failed.')
    )
  }
  printResult({ ...started, result: { signedIn: name } }, ctx.json, () => `Signed in to ${name}.`)
}

/** Whether Orca signs the bot in to the tool itself, as the host lists it. */
async function signsInItself(
  ctx: HandlerContext,
  target: { botId?: string },
  name: string
): Promise<boolean> {
  const { result } = await callBots(ctx.client, 'bots.tools.list', target)
  return 'own' in result && result.own.some((tool) => tool.name === name && tool.signIn)
}

/** Names the same bot and server again, so the printed command works from any shell. */
function toolsCommand(flags: HandlerContext['flags'], action?: string): string {
  const bot = getPresentStringFlag(flags, 'bot')
  return [
    `${resolveInvokedCliCommand()} bot tools`,
    action,
    followUpServerFlag(flags),
    bot && `--bot ${quoteCliCommandArgument(bot)}`
  ]
    .filter(Boolean)
    .join(' ')
}

const connectCommand = (flags: HandlerContext['flags'], name: string): string =>
  toolsCommand(flags, `connect ${quoteCliCommandArgument(name)}`)

export const BOT_TOOLS_HANDLERS: Record<string, CommandHandler> = {
  'bot tools': async ({ flags, client, json }) => {
    const params = await target({ flags, client })
    const listed = await callBots(client, 'bots.tools.list', params)
    const { result: checked } = await callBots(client, 'bots.tools.problems', params)
    printResult(
      { ...listed, result: { ...listed.result, problems: checked.problems } },
      json,
      (value) => formatBotTools(value, value.problems, flags)
    )
  },
  'bot tools add': async ({ flags, client, json }) => {
    const name = getPresentNonBlankStringFlag(flags, 'name')
    const result = await callBots(client, 'bots.tools.add', {
      ...(await target({ flags, client })),
      source: getRequiredStringFlag(flags, 'source'),
      ...(name ? { name } : {})
    })
    printResult(result, json, ({ tool }) =>
      tool.remote
        ? `Added ${tool.name}. If it needs a sign-in: \`${connectCommand(flags, tool.name)}\`.`
        : `Added ${tool.name}.`
    )
  },
  'bot tools rm': async ({ flags, client, json }) => {
    const params = await target({ flags, client })
    const name = getRequiredStringFlag(flags, 'name')
    // The host's remove reports any name as removed, so a typo or inherited tool would "succeed".
    const { result: tools } = await callBots(client, 'bots.tools.list', params)
    if (!tools.own.some((tool) => tool.name === name)) {
      const inherited = tools.inherited.some((tool) => tool.name === name)
      throw new RuntimeClientError(
        'not_found',
        inherited
          ? `${name} comes from your ${botAgentName(tools.agent)}'s own config, not this bot's tools; remove it there.`
          : `This bot has no tool named ${name}. Run \`${toolsCommand(flags)}\` to see its tools.`
      )
    }
    const result = await callBots(client, 'bots.tools.remove', {
      ...params,
      name
    })
    printResult(result, json, ({ removed }) => `Removed ${removed}.`)
  },
  'bot tools connect': async (ctx) => {
    const { flags, client, json } = ctx
    const name = getRequiredStringFlag(flags, 'name')
    const finish = getPresentNonBlankStringFlag(flags, 'finish')
    // A paired server signs in for this device; its page's address is pasted back while this waits.
    if (client.isRemote) {
      const bot = await target({ flags, client })
      if (await signsInItself(ctx, bot, name)) {
        if (finish) {
          throw new RuntimeClientError(
            'invalid_argument',
            `Run \`${connectCommand(flags, name)}\` and paste the address when it asks.`
          )
        }
        await runRemoteBotToolSignIn(ctx, bot, name)
        return
      }
    }
    if (finish) {
      const finished = await callBots(client, 'bots.tools.finishSignIn', {
        ...(await target({ flags, client })),
        name,
        address: finish
      })
      printResult(finished, json, () => `Signed in to ${name}.`)
      return
    }
    const result = await callBots(client, 'bots.tools.connect', {
      ...(await target({ flags, client })),
      name
    })
    printResult(result, json, ({ authorizationUrl }: ConnectOutput) =>
      authorizationUrl
        ? `Ask your owner to open this page and sign in to ${name}:\n${authorizationUrl}\nIf their browser then shows a page that can't load, finish with \`${connectCommand(flags, name)} --finish <that address>\`.`
        : `The sign-in page for ${name} opened in the browser.`
    )
  }
}
