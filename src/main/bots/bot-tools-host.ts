// A bot's tools on the host that runs it: kept in its home folder, checked and signed in through its
// agent's own CLI, under the account its next turn uses.
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import { setTimeout as delay } from 'node:timers/promises'
import { runProcess } from '@orca/process-host'
import type {
  BotInheritedTool,
  BotToolProblem,
  BotTools,
  BotToolServer,
  BotToolInput
} from '../../shared/bot-tools'
import { runCodexAppServerSession } from '../codex/app-server/codex-app-server-session'
import { readClaudeInheritedTools } from './bot-tools-claude'
import { agentOwnMcpConfig } from '../mcp-servers/agent-own-mcp-server-names'
import { formatAgentTypeLabel } from '../../shared/agent-status/presentation/agent-type-label'
import {
  codexTakenToolProblems,
  codexTakenToolProblem,
  codexThread,
  codexToolProblems,
  readCodexStdioToolNames
} from './bot-tools-codex'
import {
  listedBotOwnTools,
  readBotToolServers,
  changeBotToolServers,
  type BotToolNewCredential
} from './bot-tools-file'
import { resolveBotToolInput, withSavedBotToolHeaders } from './bot-tool-details'
import { claudeBotToolProblems } from './bot-tools-claude-check'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { redactBotToolProblems } from './bot-tool-redaction'
import { cliWithLaunchTools, withRelayProblems } from './bot-launch-tools'
import {
  hasBotToolsCli,
  type BotToolsCli,
  type BotToolsFolder,
  type BotToolsHome
} from './bot-tools-home'
import { readBotToolCredentialsReader } from './bot-tool-credentials-async'
import { lostBotToolLoginProblems, lostBotToolLogins } from './tool-oauth/bot-tool-lost-login'

export { hasBotToolsCli, type BotToolsCli, type BotToolsFolder, type BotToolsHome }

const CLI_TIMEOUT_MS = 60_000

const cliEnv = (cli: BotToolsCli): Record<string, string> =>
  cli.agent === 'codex' && cli.accountHome ? { ...cli.env, CODEX_HOME: cli.accountHome } : cli.env

export function runBotToolsCli(cli: BotToolsCli, args: readonly string[], cwd = cli.folder) {
  return runProcess({
    program: cli.command,
    args: [...cli.prefixArgs, ...args],
    cwd,
    env: cliEnv(cli),
    timeoutMs: CLI_TIMEOUT_MS
  })
}

export function codexSession<T>(
  cli: BotToolsCli,
  timeoutMs: number,
  body: Parameters<typeof runCodexAppServerSession<T>>[1],
  signal?: AbortSignal
): Promise<T> {
  return runCodexAppServerSession(
    {
      command: cli.command,
      args: [...cli.prefixArgs, 'app-server'],
      cwd: cli.folder,
      cliPath: cli.command,
      env: cliEnv(cli),
      timeoutMs,
      treeKillOnFinish: true,
      signal
    },
    body
  ).catch((error: unknown) => {
    if (error instanceof BotFailureError) {
      throw error
    }
    throw new BotFailureError('toolCodexCheckFailed')
  })
}

/**
 * The tools the bot gets from its owner's own agent config, as its chats load them: the servers
 * kept on (Claude Code's plugins too). Codex reads the account its turns run on; another agent
 * reads the files its launch environment names, the bot folder's and OpenCode's inline config.
 */
export async function inheritedTools(cli: BotToolsHome): Promise<BotInheritedTool[]> {
  return (await ownerServers(cli)).inherited
}

/** The inherited tools, and the names an own tool can't take. */
async function ownerServers(
  cli: BotToolsHome
): Promise<{ inherited: BotInheritedTool[]; taken: ReadonlySet<string> }> {
  if (cli.agent === 'claude') {
    const inherited = await readClaudeInheritedTools(cli.accountHome)
    return { inherited, taken: new Set(inherited.flatMap((t) => (t.plugin ? [] : [t.name]))) }
  }
  if (cli.agent === 'codex') {
    if (!cli.accountHome) {
      return { inherited: [], taken: new Set() }
    }
    const off = await ownServersOff('codex', { CODEX_HOME: cli.accountHome }, null)
    // Codex merges a bot's server into the owner's of its name, and a switched-off one stays off.
    return { inherited: keptOn(off), taken: new Set(off.keys()) }
  }
  const inherited = keptOn(await ownServersOff(cli.agent, cli.env ?? process.env, cli.folder))
  return { inherited, taken: new Set(inherited.map(({ name }) => name)) }
}

/** Whether each own server of the agent is off: the last file naming it wins, as in the agent. */
async function ownServersOff(
  agent: string,
  env: NodeJS.ProcessEnv,
  cwd: string | null
): Promise<Map<string, boolean>> {
  const { entries, orcaOwned } = await agentOwnMcpConfig(agent, env, cwd, { asLaunched: true })
  const off = new Map<string, boolean>()
  for (const { name, disabled, keepsEarlierSwitch } of entries) {
    if (!orcaOwned.has(name)) {
      off.set(name, keepsEarlierSwitch ? (off.get(name) ?? false) : disabled)
    }
  }
  return off
}

const keptOn = (off: ReadonlyMap<string, boolean>): BotInheritedTool[] =>
  [...off].flatMap(([name, disabled]) => (disabled ? [] : [{ name }]))

/** The owner's Codex stdio servers, read from the same config.toml as its inherited tools. */
export async function codexStdioToolNames(cli: BotToolsCli): Promise<ReadonlySet<string>> {
  return cli.accountHome ? await readCodexStdioToolNames(cli.accountHome) : new Set()
}

export async function listBotTools(cli: BotToolsHome): Promise<BotTools> {
  const [servers, inherited] = await Promise.all([
    readBotToolServers(cli.folder),
    inheritedTools(cli)
  ])
  return {
    agent: cli.agent,
    own: await listedBotOwnTools(servers, cli.folder),
    inherited
  }
}

type ProblemsScope = { remote?: boolean; only?: ReadonlySet<string>; signal?: AbortSignal }

/**
 * Only the bot's own tools that need something; a working one isn't listed. `remote` checks only
 * the URL servers (no command starts), `only` just those it names; `signal` stops the check.
 */
export async function botToolProblems(
  cli: BotToolsHome,
  { remote = false, only, signal }: ProblemsScope = {}
): Promise<Record<string, BotToolProblem>> {
  const own = (await readBotToolServers(cli.folder)).filter((tool) => only?.has(tool.name) ?? true)
  // Its chats start without them, so each row says why instead of looking ready.
  const off = acpLaunchSpecFor(cli.agent)?.botToolsOff
  if (off) {
    const detail = `Off: ${off}.`
    return Object.fromEntries(own.map((server) => [server.name, { kind: 'failed', detail }]))
  }
  const scoped = own.filter((server) => !remote || 'url' in server)
  // Codex runs the owner's stdio server of a taken name instead, even for a tool Orca signs in to.
  const ownerStdioNames = cli.agent === 'codex' ? await codexStdioToolNames(cli) : new Set<string>()
  // A tool Orca signs in to has its state from Orca's own store; checking it would start it. One
  // whose saved login is lost is known without a check, which would only meet the relay's refusal.
  signal?.throwIfAborted()
  const reader = await readBotToolCredentialsReader(cli.folder, scoped)
  const lost = lostBotToolLoginProblems(scoped, await lostBotToolLogins(reader, scoped, signal))
  signal?.throwIfAborted()
  const taken = { ...lost, ...codexTakenToolProblems(scoped, ownerStdioNames) }
  const skipCred = (id: string | undefined) =>
    Boolean(id && (reader.oauth(id) || reader.unreadable(id)))
  const servers = scoped.filter(
    (s) => !Object.hasOwn(taken, s.name) && !('url' in s && skipCred(s.credential))
  )
  // Another agent has no CLI check, so its rows show no problem, as a Claude or Codex row it confirmed.
  if (servers.length === 0 || !hasBotToolsCli(cli)) {
    return taken
  }
  signal?.throwIfAborted()
  const launch = await cliWithLaunchTools(cli, servers)
  if (cli.agent === 'claude') {
    const checked = await claudeBotToolProblems(launch.cli, launch.tools, signal)
    return { ...withRelayProblems(cli, servers, redactBotToolProblems(checked, servers)), ...taken }
  }
  const known = new Set<string>()
  const recordRefused = (name: string): void => {
    known.add(name)
    taken[name] = codexTakenToolProblem(name)
  }
  const incomplete = (): Record<string, BotToolProblem> =>
    Object.fromEntries(
      servers
        .filter(({ name }) => !known.has(name))
        .map(({ name }) => [name, { kind: 'unconfirmed' }])
    )
  return codexSession(
    launch.cli,
    CLI_TIMEOUT_MS,
    async (rpc) => {
      // A remote check starts no command, and the retry would start the owner's one of that name.
      const { threadId, leftOut } = await codexThread(
        rpc,
        launch.cli,
        launch.tools,
        ownerStdioNames,
        (name) => {
          recordRefused(name)
          if (remote) {
            throw new BotFailureError('toolCodexCheckFailed')
          }
        }
      )
      const names = servers.map(({ name }) => name).filter((name) => !leftOut.includes(name))
      const deadline = Date.now() + 30_000
      let problems: Map<string, BotToolProblem>
      do {
        signal?.throwIfAborted()
        const answer = await rpc.request('mcpServerStatus/list', {
          threadId,
          detail: 'toolsAndAuthOnly'
        })
        problems = codexToolProblems(answer, names)
        if (![...problems.values()].some((problem) => problem.kind === 'unconfirmed')) {
          break
        }
        await delay(100, undefined, { signal })
      } while (Date.now() < deadline)
      return {
        ...withRelayProblems(cli, servers, redactBotToolProblems(problems, servers)),
        ...taken
      }
    },
    signal
  ).catch((error: unknown) => {
    if (signal?.aborted || known.size === 0) {
      throw error
    }
    return { ...incomplete(), ...taken }
  })
}

/** A name the bot or its owner already uses would merge into, or shadow, the other server. */
export async function botToolNameTaken(
  cli: BotToolsHome,
  name: string,
  editingName?: string
): Promise<BotFailureError | null> {
  const [servers, owner] = await Promise.all([readBotToolServers(cli.folder), ownerServers(cli)])
  if (servers.some((server) => server.name === name && server.name !== editingName)) {
    return new BotFailureError('toolNameTaken', { name })
  }
  const agent = cli.agent === 'claude' ? 'Claude Code' : formatAgentTypeLabel(cli.agent)
  return owner.taken.has(name) ? new BotFailureError('toolNameTakenByAgent', { agent, name }) : null
}

export async function addBotTool(
  cli: BotToolsHome,
  server: BotToolServer,
  credentials?: ReadonlyMap<string, BotToolNewCredential>
): Promise<void> {
  const taken = await botToolNameTaken(cli, server.name)
  if (taken) {
    throw taken
  }
  await changeBotToolServers(
    cli.folder,
    (servers) => {
      if (servers.some((entry) => entry.name === server.name)) {
        throw new BotFailureError('toolNameTaken', { name: server.name })
      }
      return [...servers, server]
    },
    undefined,
    undefined,
    credentials
  )
}

export async function updateBotTool(
  cli: BotToolsHome,
  name: string,
  version: string,
  input: BotToolInput
): Promise<BotToolServer> {
  const taken = await botToolNameTaken(cli, input.name, name)
  if (taken) {
    throw taken
  }
  let updated: BotToolServer | undefined
  await changeBotToolServers(
    cli.folder,
    (servers) => {
      const previous = servers.find((entry) => entry.name === name)
      if (!previous) {
        throw new BotFailureError('toolGone')
      }
      updated = resolveBotToolInput(input, withSavedBotToolHeaders(cli.folder, previous))
      const replacement = updated
      return servers.map((server) => (server.name === name ? replacement : server))
    },
    version,
    { from: name, to: input.name }
  )
  if (!updated) {
    throw new BotFailureError('toolNotUpdated')
  }
  return updated
}
