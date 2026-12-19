// A bot's tools on the host that runs it: kept in its home folder, checked and signed in through its
// agent's own CLI, under the account its next turn uses.
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import { setTimeout as delay } from 'node:timers/promises'
import { runProcess } from '@orca/process-host'
import type { BotToolProblem, BotTools, BotToolServer, BotToolInput } from '../../shared/bot-tools'
import { runCodexAppServerSession } from '../codex/app-server/codex-app-server-session'
import { formatAgentTypeLabel } from '../../shared/agent-status/presentation/agent-type-label'
import {
  codexTakenToolProblems,
  codexTakenToolProblem,
  codexThread,
  codexToolProblems,
  readCodexStdioToolNames
} from './bot-tools-codex'
import { inheritedTools, ownerServers, takenAgentToolNames } from './bot-tools-inherited'
import {
  listedBotOwnTools,
  readBotToolServers,
  changeBotToolEntries,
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
import { botToolNamingFingerprint, dropBotToolNaming } from './tool-oauth/bot-tool-naming-flag'
import { botToolNameById, isRequestedBotTool } from './bot-tools-path'

export {
  hasBotToolsCli,
  inheritedTools,
  takenAgentToolNames,
  type BotToolsCli,
  type BotToolsFolder,
  type BotToolsHome
}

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

/** Edits the tool `id` names, else the one named `name`; answers it as saved and the name it had. */
export async function updateBotTool(
  cli: BotToolsHome,
  name: string,
  version: string,
  input: BotToolInput,
  id?: string
): Promise<{ server: BotToolServer; from: string }> {
  // Only to leave the tool's own name free; the write picks the tool, under the version it checks.
  const own = id ? await botToolNameById(cli.folder, name, id) : name
  const taken = await botToolNameTaken(cli, input.name, own)
  if (taken) {
    throw taken
  }
  let updated: BotToolServer | undefined
  let credentialId: string | undefined
  let before: string | undefined
  // Its `from` is the name the write finds, which the tool's other per-name state moves from.
  const rename = { from: own, to: input.name }
  let stored: Record<string, unknown> | undefined
  await changeBotToolEntries(
    cli.folder,
    (entries) => {
      const previous = entries.find(({ server }) =>
        isRequestedBotTool(
          { name: server.name, credential: 'url' in server ? server.credential : undefined },
          name,
          id
        )
      )?.server
      if (!previous) {
        throw new BotFailureError('toolGone')
      }
      // The new name against this snapshot, whatever an earlier read let through.
      if (entries.some(({ server }) => server !== previous && server.name === input.name)) {
        throw new BotFailureError('toolNameTaken', { name: input.name })
      }
      rename.from = previous.name
      const withHeaders = withSavedBotToolHeaders(cli.folder, previous)
      before = botToolNamingFingerprint(withHeaders)
      updated = resolveBotToolInput(input, withHeaders)
      credentialId = 'url' in previous ? previous.credential : undefined
      const replacement = updated
      return entries.map(({ server }) => ({ server: server === previous ? replacement : server }))
    },
    {
      expectedVersion: version,
      rename,
      // As this write stored it: a new address got a new sign-in in it.
      stored: (servers) => (stored = servers.find((entry) => entry.name === updated?.name))
    }
  )
  if (!updated) {
    throw new BotFailureError('toolNotUpdated')
  }
  const saved = updated
  const server =
    'url' in saved && typeof stored?.credential === 'string'
      ? { ...saved, credential: stored.credential }
      : saved
  // A save that changes nothing keeps the naming; a real edit ends it, best effort once saved (a
  // rename also refuses any entry changed since its add).
  if (credentialId && botToolNamingFingerprint(server) !== before) {
    await dropBotToolNaming({ folder: cli.folder, credentialId }).catch((error: unknown) =>
      console.warn('[bots] Could not end a tool edit’s server naming:', error)
    )
  }
  return { server, from: rename.from }
}
