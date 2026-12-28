import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  openClaudeStreamJsonConnection,
  type ClaudeStreamJsonLaunch
} from '../../claude/claude-stream-json-connection'
import type { BotToolProblem } from '../../../shared/bot-tools'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { forgetClaudeNeedsAuth } from '../../claude/configuration/claude-needs-auth-cache'
import { claudeServerConfigs } from './bot-tools-claude'
import type { BotToolsCli } from './bot-tools-host'
import { noteClaudeMcpConfigRefused } from '../../mcp-servers/mcp-agent-problems'
import { withSessionMcpToolsEnv, type SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import {
  CLAUDE_MCP_CONFIG_FLAG,
  claudeCliFlagSupport,
  claudeManagedSettingsRefuse,
  type ClaudeCliFlagCheck
} from '../../claude/cli-capabilities/claude-cli-flag-support'
import {
  claudeLaunchServersFor,
  claudeMcpServersDelivery,
  learnClaudeMcpServersDeliveryRefusal
} from '../../claude/structured/launch/claude-structured-launch-flags'

/** Why a relayed tool was left out of the check: Claude Code's version couldn't be read. */
const NOT_SENT_UNKNOWN_VERSION =
  "Not checked: Orca couldn't read Claude Code's version, so tools that go through Orca's relay aren't given to it."

/** Why the bot's tools are off when its owner's organization refuses --mcp-config. */
const REFUSED_BY_MANAGED_SETTINGS =
  "Off: your organization's Claude Code managed settings refuse MCP servers."

export async function claudeBotToolProblems(
  cli: BotToolsCli,
  launchTools: SessionMcpTools,
  signal?: AbortSignal
): Promise<{ checked: Map<string, BotToolProblem>; notChecked: Record<string, BotToolProblem> }> {
  const cliLaunch = {
    command: cli.command,
    prefixArgs: cli.prefixArgs,
    cwd: cli.folder,
    env: cli.env
  }
  const check: ClaudeCliFlagCheck = (flag, ...budget) =>
    claudeCliFlagSupport.check(flag, cliLaunch, ...budget)
  const { tools, mcpServersDelivery } = await claudeLaunchServersFor(
    launchTools,
    await claudeMcpServersDelivery(check),
    check
  )
  // Only the servers Claude was given are waited for; any left out are reported at once.
  const servers = tools.servers
  // Apart from the checked rows, so nothing the check or the relay learns replaces why.
  const notChecked = Object.fromEntries(
    launchTools.servers
      .filter((server) => !servers.some((sent) => sent.name === server.name))
      .map((server) => [server.name, { kind: 'failed', detail: NOT_SENT_UNKNOWN_VERSION } as const])
  )
  if (servers.length === 0) {
    return { checked: new Map(), notChecked }
  }
  const launch: ClaudeStreamJsonLaunch = {
    pathToClaudeCodeExecutable: cli.command,
    prefixArgs: cli.prefixArgs,
    cwd: cli.folder,
    env: withSessionMcpToolsEnv(cli.env, tools),
    options: {
      settingSources: ['user', 'project', 'local'],
      settings: { disableAllHooks: true },
      mcpServers: await claudeServerConfigs(tools.servers),
      mcpServersDelivery
    }
  }
  // A check let go of while its launch was prepared starts no CLI.
  signal?.throwIfAborted()
  if (servers.length > 0) {
    const defaultHome =
      readEnvironmentVariable(
        cli.env,
        process.platform === 'win32' ? 'USERPROFILE' : 'HOME',
        process.platform
      )?.trim() || homedir()
    const configuredDir =
      readEnvironmentVariable(cli.env, 'CLAUDE_CONFIG_DIR', process.platform)?.trim() ||
      cli.accountHome?.trim()
    const configDir = configuredDir
      ? resolve(cli.folder, configuredDir)
      : join(defaultHome, '.claude')
    await waitForPromiseWithSignal(
      forgetClaudeNeedsAuth(
        configDir,
        servers.map((server) => server.name)
      ),
      signal
    )
    signal?.throwIfAborted()
  }
  // A CLI that refuses the servers' delivery is remembered, so the next check sends them on argv.
  const connection = await openClaudeStreamJsonConnection(launch, {
    onExit: (error) => claudeCliFlagSupport.observeExit(cliLaunch, error)
  })
  learnClaudeMcpServersDeliveryRefusal(claudeCliFlagSupport, launch, connection)
  // Aborting closes the CLI at once, failing a status request still under way.
  const closeOnAbort = (): void => void connection.close()
  signal?.addEventListener('abort', closeOnAbort, { once: true })
  let closed = false
  let problems = new Map<string, BotToolProblem>()
  try {
    const deadline = Date.now() + 30_000
    do {
      signal?.throwIfAborted()
      problems = new Map(servers.map((server) => [server.name, { kind: 'unconfirmed' }]))
      const statuses = await connection.mcpServerStatus()
      // Claude took the servers and answered: managed settings don't refuse Orca's servers now.
      noteClaudeMcpConfigRefused(false)
      for (const server of statuses) {
        if (!problems.has(server.name)) {
          continue
        }
        if (server.status === 'connected') {
          problems.delete(server.name)
        } else if (server.status === 'needs-auth') {
          problems.set(server.name, { kind: 'sign-in' })
        } else if (server.status === 'failed') {
          problems.set(server.name, { kind: 'failed' })
        }
      }
      if (![...problems.values()].some((problem) => problem.kind === 'unconfirmed')) {
        break
      }
      await delay(100, undefined, { signal })
    } while (Date.now() < deadline)
  } catch (error) {
    signal?.throwIfAborted()
    const refused = claudeManagedSettingsRefuse(error, CLAUDE_MCP_CONFIG_FLAG.option)
    const failed = 'Claude Code could not check the tools. Check its setup and try again.'
    // With tools left out, the failure is only the sent tools' row, so the others keep theirs.
    if (!refused && Object.keys(notChecked).length === 0) {
      throw new Error(failed)
    }
    if (refused) {
      noteClaudeMcpConfigRefused(true)
    }
    // Chats start without these tools then, so each row says why instead of a failed check.
    problems = new Map(
      servers.map((server) => [
        server.name,
        { kind: 'failed', detail: refused ? REFUSED_BY_MANAGED_SETTINGS : failed }
      ])
    )
  } finally {
    signal?.removeEventListener('abort', closeOnAbort)
    closed = await connection.close()
  }
  if (!closed) {
    throw new Error('Claude Code tool check is still closing. Try again once it stops.')
  }
  return { checked: problems, notChecked }
}
