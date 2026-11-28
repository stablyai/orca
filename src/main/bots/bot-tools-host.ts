// A bot's tools on the host that runs it: kept in its home folder, checked and signed in through its
// agent's own CLI, under the account its next turn uses.
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import type {
  BotInheritedTool,
  BotToolProblem,
  BotTools,
  BotToolServer,
  BotToolInput
} from '../../shared/bot-tools'
import { readClaudeInheritedTools } from './bot-tools-claude'
import {
  codexTakenToolProblems,
  readCodexInheritedToolNames,
  readCodexStdioToolNames
} from './bot-tools-codex'
import { codexBotToolProblems } from './bot-tools-codex-check'
import { codexToolCheckBasis, type CodexChatArgs } from './bot-tools-codex-args'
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

import { codexSession, runBotToolsCli } from './bot-tools-cli'

export { codexSession, runBotToolsCli }

/** The tools the bot gets from its owner's own Claude Code or Codex config; none read for another agent. */
export async function inheritedTools(cli: BotToolsHome): Promise<BotInheritedTool[]> {
  if (cli.agent === 'claude') {
    return await readClaudeInheritedTools(cli.accountHome)
  }
  if (cli.agent !== 'codex') {
    return []
  }
  const names = cli.accountHome ? await readCodexInheritedToolNames(cli.accountHome) : []
  return names.map((name) => ({ name }))
}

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
    inherited,
    ...(cli.agent === 'codex' ? { checkBasis: codexToolCheckBasis(cli.chatArgs) } : {})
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
  const chatArgs = hasBotToolsCli(cli) && cli.agent === 'codex' ? cli.chatArgs : undefined
  if (chatArgs && 'invalid' in chatArgs) {
    // A chat can't launch with these Arguments, so none of its tools run: each row says why.
    return Object.fromEntries(
      scoped.map((server) => [server.name, { kind: 'failed', detail: chatArgs.invalid }])
    )
  }
  // Codex runs the owner's stdio server of a taken name instead, even for a tool Orca signs in to.
  const ownerStdioNames = cli.agent === 'codex' ? await codexStdioToolNames(cli) : new Set<string>()
  // A tool Orca signs in to has its state from Orca's own store; checking it would start it. One
  // whose saved login is lost is known without a check, which would only meet the relay's refusal.
  signal?.throwIfAborted()
  const reader = await readBotToolCredentialsReader(cli.folder, scoped)
  const lost = lostBotToolLoginProblems(scoped, await lostBotToolLogins(reader, scoped, signal))
  signal?.throwIfAborted()
  const taken = { ...lost, ...codexTakenToolProblems(scoped, ownerStdioNames) }
  const candidates = scoped.filter((server) => !Object.hasOwn(taken, server.name))
  const skipCred = (id: string | undefined) =>
    Boolean(id && (reader.oauth(id) || reader.unreadable(id)))
  const servers = candidates.filter((server) => !('url' in server && skipCred(server.credential)))
  // Another agent has no CLI check, so its rows show no problem, as a Claude or Codex row it confirmed.
  if (!hasBotToolsCli(cli) || (cli.agent === 'claude' ? servers : candidates).length === 0) {
    return taken
  }
  signal?.throwIfAborted()
  if (cli.agent === 'claude') {
    const launch = await cliWithLaunchTools(cli, servers)
    const checked = await claudeBotToolProblems(launch.cli, launch.tools, signal)
    return { ...withRelayProblems(cli, servers, redactBotToolProblems(checked, servers)), ...taken }
  }
  return await codexBotToolProblems(
    cli,
    { candidates, startable: servers, taken, ownerStdioNames },
    { remote, signal }
  )
}

/** A name the bot or its owner already uses would merge into, or shadow, the other server. */
export async function botToolNameTaken(
  cli: BotToolsHome,
  name: string,
  editingName?: string
): Promise<BotFailureError | null> {
  const [servers, inherited] = await Promise.all([
    readBotToolServers(cli.folder),
    inheritedTools(cli)
  ])
  if (servers.some((server) => server.name === name && server.name !== editingName)) {
    return new BotFailureError('toolNameTaken', { name })
  }
  const agent = cli.agent === 'claude' ? 'Claude Code' : 'Codex'
  return inherited.some((tool) => !tool.plugin && tool.name === name)
    ? new BotFailureError('toolNameTakenByAgent', { agent, name })
    : null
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
