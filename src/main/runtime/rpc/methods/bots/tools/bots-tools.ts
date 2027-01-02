import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { botToolsEpoch, forgetBotToolsEpoch } from '../../../../../bots/tools/bot-tools-revision'
import { join } from 'node:path'
import { requireLegacyAgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { BotOwnTool, BotToolServer } from '#shared/bot-tools'
import type { Bot, BotAgent } from '#shared/bot-types'
import {
  BotToolAdd,
  BotToolUpdate,
  BotToolFinishSignIn,
  BotToolTarget,
  BotToolsList,
  BotToolProblems
} from '#shared/rpc-contract/bots-tools-params'
import { botHomeFolder, botsRootFolder } from '../../../../../bots/workspaces/bot-home'
import { resolveBotMcpWorkspaceKey } from '../../../../../bots/workspaces/bot-project-session-context'
import { forgetBotToolCredentialsAsync } from '../../../../../bots/tools/bot-tool-credentials-async'
import { revokeBotToolSignIns } from '../../../../../bots/tool-oauth/bot-tool-oauth-revoke'
import {
  botOwnTool,
  changeBotToolServers,
  readBotToolServers
} from '../../../../../bots/tools/bot-tools-file'
import {
  addSortedBotTool,
  connectOwnedBotTool,
  ownedBotToolSignInStatus
} from '../../../../../bots/tool-oauth/bot-tool-owned-sign-in'
import { ClaudeMirrorScrubs } from '../../../../../bots/tools/bot-tool-secret-scrub'
import { existsSync } from 'node:fs'
import { botToolRelay } from '../../../../../bots/tool-relay/bot-tool-relay'
import { getProfileUserDataPath } from '../../../../../orca-profiles/profile-storage-paths'
import {
  botToolProblems,
  hasBotToolsCli,
  listBotTools,
  updateBotTool,
  type BotToolsFolder,
  type BotToolsHome
} from '../../../../../bots/tools/bot-tools-host'
import { forgetBotTools, removeBotTool } from '../../../../../bots/tools/bot-tools-removal'
import {
  botToolSignInStatus,
  connectBotTool,
  forgetBotToolSignIns,
  finishBotToolSignIn
} from '../../../../../bots/tools/bot-tools-sign-in'
import {
  cancelHostListHealthChecks,
  joinHostListHealthCheck
} from '../../../../../mcp-servers/mcp-host-list-health-checks'
import { parseBotToolPaste } from '#shared/bot-tool-paste'
import { readBotToolDetails, resolveBotToolInput } from '../../../../../bots/tools/bot-tool-details'
import { claudeConfigDirEnvPatch } from '../../../../../claude/structured/launch/claude-config-dir-pin'
import { lazyAgentAccountLaunchContext } from '../../../../agent-session/launch/structured-agent-account-launch-env'
import { structuredAgentHostLaunchSources } from '../../../../agent-session/launch/structured-agent-launch-support'
import { structuredAgentRuntimeMetadata } from '../../../../agent-session/installation/structured-agent-runtime-metadata'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { appendOrcaChatCard } from '../../../../orca-chat-card'
import { defineMethod, sharedByBot, InvalidArgumentError } from '../../../core'
import { notifyAfterToolWrite, refuseFromLook, targetBot } from './tools-target'
import { problemsClient } from '../../problems-client'
import { rememberClientWrite } from '../../client-writes/client-write-answers'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

const botToolSignInFolder = (botId: string): string =>
  join(getProfileUserDataPath(), 'bot-tool-sign-in', botId)

/** The bot's tools on this host, with the agent CLI and account its next turn runs for Claude Code and Codex. */
export async function botToolsHome(rt: OrcaRuntimeService, bot: Bot, agent = bot.agent) {
  const bots = rt.parts.bots.records.list()
  const current = bots.find((entry) => entry.id === bot.id)
  return toolsHomeFor(rt, agent, {
    botId: bot.id,
    folder: botHomeFolder(bot),
    signInFolder: botToolSignInFolder(bot.id),
    // Sample live opt-in alongside hostRevocationGeneration so a stale Bot snapshot can't restore a revoked grant.
    hostMcpServers: current?.hostMcpServers === true,
    hostRevocationGeneration: botToolRelay.hostRevocationGeneration(bot.id),
    otherBotFolders: bots
      .filter((other) => other.id !== bot.id && other.agent === agent)
      .map((other) => botHomeFolder(other))
  })
}

/** A tools folder with the CLI and account a new Claude Code or Codex chat runs; else its env. */
export async function toolsHomeFor(
  runtime: OrcaRuntimeService,
  agent: BotAgent,
  folder: BotToolsFolder
): Promise<BotToolsHome> {
  if (agent !== 'claude' && agent !== 'codex') {
    return { ...folder, agent, resolveLaunch: lazyAgentAccountLaunchContext(agent, runtime) }
  }
  const release = new AbortController()
  try {
    const sources = await structuredAgentHostLaunchSources(agent, runtime, release.signal)
    const program = structuredAgentRuntimeMetadata(agent)?.chatProgram
    if (!program) {
      throw new InvalidArgumentError(`${agent} isn't available on this computer.`)
    }
    const { command, prefixArgs, env } = await program.resolve(sources.env, sources.commandSettings)
    const home = requireLegacyAgentSessionAccountHome(sources.accountHome).path
    // As a chat's launch pins it: only a non-default home; the CLI then reads the config dir its env names.
    const cliEnv = agent === 'claude' ? { ...env, ...claudeConfigDirEnvPatch(home, { env }) } : env
    return {
      ...folder,
      agent,
      command,
      prefixArgs: [...prefixArgs],
      env: cliEnv,
      accountHome: agent === 'claude' ? cliEnv.CLAUDE_CONFIG_DIR?.trim() || null : home
    }
  } finally {
    release.abort()
  }
}

const scrubs = new WeakMap<OrcaRuntimeService, ClaudeMirrorScrubs>()

/**
 * Moves saved values an older Orca left in the bot's tools file, and in the Claude config of the
 * account its CLI runs on now, to the credential store; throws when that can't be done.
 */
export async function scrubBotToolSecrets(rt: OrcaRuntimeService, bot: Bot, agent = bot.agent) {
  await readBotToolServers(botHomeFolder(bot))
  if (agent !== 'claude' || !existsSync(botToolSignInFolder(bot.id))) {
    return
  }
  const state = scrubs.get(rt) ?? new ClaudeMirrorScrubs()
  scrubs.set(rt, state)
  const home = await botToolsHome(rt, bot, agent)
  if (hasBotToolsCli(home)) {
    await state.ensure(home)
  }
}

/** Signs a bot's tools out before the bot is deleted; a CLI that can't run doesn't stop the delete.
 *  `servers`: read before its folder went, which the CLI then can't run in. */
export async function forgetDeletedBotTools(
  runtime: OrcaRuntimeService,
  bot: Bot,
  servers?: readonly BotToolServer[]
): Promise<void> {
  const warn = (message: string) => (error: unknown) => console.warn(message, error)
  forgetBotToolSignIns(bot.id)
  forgetBotToolsEpoch(botHomeFolder(bot))
  await botToolsHome(runtime, bot)
    .then((home) => forgetBotTools(servers ? { ...home, folder: botsRootFolder() } : home, servers))
    .catch(warn("[bots] signing out a deleted bot's tools failed:"))
  // Whether or not its CLI could run, the bot's token and saved values go with it.
  await botToolRelay
    .revoke(bot.id)
    .catch(warn("[bots] a deleted bot's kept tool grant could not be removed:"))
  revokeBotToolSignIns(await forgetBotToolCredentialsAsync(botHomeFolder(bot)))
}

/** The bot keeps its tools, each without the sign-in, key or variables somebody gave it. */
export async function signOutBotTools(runtime: OrcaRuntimeService, bot: Bot): Promise<void> {
  const folder = botHomeFolder(bot)
  forgetBotToolSignIns(bot.id)
  // A CLI that can't run doesn't keep the rest.
  await botToolsHome(runtime, bot)
    .then((home) => forgetBotTools(home))
    .catch((error: unknown) => console.warn("[bots] signing out a bot's tools failed:", error))
  await botToolRelay.revoke(bot.id)
  revokeBotToolSignIns(await forgetBotToolCredentialsAsync(folder))
  await changeBotToolServers(folder, (servers) =>
    servers.map((server) => {
      if ('url' in server) {
        return server
      }
      const { env: _env, ...tool } = server
      return tool
    })
  )
}

/** A pasted URL, or the command line that starts a server; its name from the URL or package. */
export function botToolServerOf(source: string, name?: string): BotToolServer {
  const parsed = parseBotToolPaste(source, process.platform)
  return { ...parsed, name: name ?? parsed.name }
}

export const BOT_TOOLS_METHODS = [
  defineMethod({
    name: 'bots.tools.list',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: BotToolsList,
    handler: async (params, context) => {
      const bot = targetBot(params, context)
      const listed = await listBotTools(await botToolsHome(context.runtime, bot))
      const shareScope = botShareScopedView(context)
      const key = shareScope ? null : resolveBotMcpWorkspaceKey(bot, context.runtime)
      return {
        ...(shareScope?.['bots.tools.list'](listed) ?? listed),
        hostMcpServers: bot.hostMcpServers === true,
        ...(key ? { hostMcpWorkspaceKey: key } : {})
      }
    }
  }),
  defineMethod({
    name: 'bots.tools.problems',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: BotToolProblems,
    handler: async (params, context) => {
      const bot = targetBot(params, context)
      const remote = params.scope === 'remote'
      // Shared with every caller asking meanwhile; it stops once the last one's request ends. A
      // request after a tools write or sign-in (epoch) never joins a check of the old tools.
      const problems = await joinHostListHealthCheck(
        `bot\0${bot.id}\0${bot.agent}\0${remote ? 'remote' : 'all'}\0${botToolsEpoch(botHomeFolder(bot))}`,
        problemsClient(context, bot.id),
        context.signal,
        async (signal) => {
          await scrubBotToolSecrets(context.runtime, bot)
          return botToolProblems(await botToolsHome(context.runtime, bot), { remote, signal })
        }
      )
      const shared = botShareScopedView(context)
      return { problems: shared?.['bots.tools.problems'](problems) ?? problems }
    }
  }),
  defineMethod({
    name: 'bots.tools.cancelProblems',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: BotToolsList,
    handler: (params, context) => {
      // Only this caller lets go of the bot's checks; another caller's keeps running.
      cancelHostListHealthChecks(problemsClient(context, targetBot(params, context).id))
      return { cancelled: true }
    }
  }),
  defineMethod({
    name: 'bots.tools.add',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotToolAdd,
    handler: (params, context): Promise<{ tool: BotOwnTool }> =>
      rememberClientWrite('bots.tools.add', params.clientWriteId, context, async () => {
        refuseFromLook(params, context)
        const bot = targetBot(params, context)
        const given =
          'config' in params
            ? resolveBotToolInput(params.config)
            : botToolServerOf(params.source, params.name)
        const cli = await botToolsHome(context.runtime, bot)
        const tool = await notifyAfterToolWrite(context, bot, () =>
          // With a write id the caller can ask after a lost line, so the add outlives it.
          addSortedBotTool(cli, given, params.clientWriteId ? undefined : context.signal)
        )
        // Added from the bot's chat: the chat shows it, with its sign-in and a way to remove it.
        const caller = context.pairedDeviceId === undefined ? params.callerSessionId : undefined
        if (caller) {
          appendOrcaChatCard(
            caller,
            {
              kind: 'tool-added',
              botId: bot.id,
              tool: { name: tool.name, detail: tool.detail, remote: tool.remote },
              addedAt: Date.now()
            },
            'showing an added tool in its chat'
          )
        }
        return { tool }
      })
  }),
  defineMethod({
    name: 'bots.tools.context',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotToolsList,
    handler: async (params, context) => {
      const cli = await botToolsHome(context.runtime, targetBot(params, context))
      return { folder: cli.folder, platform: process.platform, agent: cli.agent }
    }
  }),
  defineMethod({
    name: 'bots.tools.details',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotToolTarget,
    handler: async (params, context) =>
      readBotToolDetails(
        (await botToolsHome(context.runtime, targetBot(params, context))).folder,
        params.name
      )
  }),
  defineMethod({
    name: 'bots.tools.update',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotToolUpdate,
    handler: async (params, context) => {
      refuseFromLook(params, context)
      const bot = targetBot(params, context)
      const cli = await botToolsHome(context.runtime, bot)
      const server = await notifyAfterToolWrite(context, bot, () =>
        updateBotTool(cli, params.name, params.version, params.config)
      )
      forgetBotToolSignIns(bot.id, params.name)
      return { tool: botOwnTool(server, cli.folder) }
    }
  }),
  defineMethod({
    name: 'bots.tools.remove',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotToolTarget,
    handler: async (params, context) => {
      refuseFromLook(params, context)
      const bot = targetBot(params, context)
      const cli = await botToolsHome(context.runtime, bot)
      await notifyAfterToolWrite(context, bot, () => removeBotTool(cli, params.name))
      forgetBotToolSignIns(bot.id, params.name)
      return { removed: params.name }
    }
  }),
  defineMethod({
    name: 'bots.tools.connect',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotToolTarget,
    handler: async (params, context) => {
      refuseFromLook(params, context)
      const bot = targetBot(params, context)
      const cli = () => botToolsHome(context.runtime, bot)
      const owned = await connectOwnedBotTool(botHomeFolder(bot), params.name, context)
      return owned ?? (await connectBotTool(bot.id, params.name, cli, context.caller))
    }
  }),
  defineMethod({
    name: 'bots.tools.finishSignIn',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotToolFinishSignIn,
    handler: async (params, context) => {
      refuseFromLook(params, context)
      const bot = targetBot(params, context)
      const { name, address } = params
      if (!(await connectOwnedBotTool(botHomeFolder(bot), name, context, address))) {
        await finishBotToolSignIn(await botToolsHome(context.runtime, bot), name, address)
      }
      return { finished: name }
    }
  }),
  defineMethod({
    // What a Connect is waiting on; read from memory and the tools file, so a client can ask often.
    name: 'bots.tools.signInStatus',
    ...sharedByBot('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: BotToolTarget,
    handler: async (params, context) => {
      const bot = targetBot(params, context)
      const owned = await ownedBotToolSignInStatus(botHomeFolder(bot), params.name)
      return owned ?? { status: botToolSignInStatus(bot.id, params.name) }
    }
  })
]
