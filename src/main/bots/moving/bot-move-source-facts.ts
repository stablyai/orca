// What the bot's old computer says before a move: what stands in the way, what goes along, and what
// its owner redoes on the new computer.
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Bot } from '#shared/bot-types'
import {
  botLarkApps,
  botLinearWorkspaces,
  botSlackApps,
  botTeamsCompanies,
  botTelegramBots,
  botDiscordServers
} from '#shared/bot-types'
import type { BotMoveContents, BotMoveLeftover, BotMoveProblem } from '#shared/bots/moving/bot-move'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { isBotBackgroundRun } from '../automations/bot-background-run-records'
import { botHomeFolder } from '../workspaces/bot-home'
import { readBotMoveHome, type BotMoveHome } from './bot-move-home'
import { BOT_MOVE_PACKAGE_MAX_BYTES } from './bot-move-package'
import { botMoveBotChats, readBotMoveTranscripts } from './bot-move-source-chats'
import { readBotMoveToolNames } from './bot-move-tool-names'
import { readBotMoveAutomations } from './bot-move-source-registrations'

async function hasUnpushedWork(folder: string): Promise<boolean> {
  try {
    const { stdout } = await gitExecFileAsync(['status', '--porcelain', '--branch'], {
      cwd: folder
    })
    const [branch = '', ...changes] = stdout.split('\n').filter(Boolean)
    return changes.length > 0 || /\[ahead \d+/.test(branch) || !branch.includes('...')
  } catch {
    return true
  }
}

async function totalBytes(paths: readonly string[]): Promise<number> {
  const sizes = await Promise.all(
    paths.map((path) =>
      stat(path).then(
        (info) => info.size,
        () => 0
      )
    )
  )
  return sizes.reduce((total, size) => total + size, 0)
}

export async function botMoveLeftovers(
  runtime: OrcaRuntimeService,
  bot: Bot,
  input: { home: BotMoveHome; carriedChats: ReadonlySet<string>; targetPlatform: string }
): Promise<BotMoveLeftover[]> {
  const automations = readBotMoveAutomations(runtime, bot, input.targetPlatform)
  const repos = runtime.parts.host.requireStore().getRepos()
  const projects = [
    ...new Set([...(bot.projectId ? [bot.projectId] : []), ...(bot.skillProjects ?? [])])
  ].map((id) => repos.find((repo) => repo.id === id)?.displayName ?? id)
  const tools = await readBotMoveToolNames(botHomeFolder(bot))
  const otherChats = (await botMoveBotChats(runtime, bot)).filter(
    (record) =>
      record.lastTurn !== undefined &&
      !input.carriedChats.has(record.sessionId) &&
      !isBotBackgroundRun(runtime.parts.bots.lookAround, record)
  )
  const list = (
    code: BotMoveLeftover['code'],
    entries: readonly unknown[],
    names?: string[]
  ): BotMoveLeftover[] =>
    entries.length > 0 ? [{ code, ...(names?.length ? { names } : {}) }] : []
  const named = (code: BotMoveLeftover['code'], names: string[]) => list(code, names, names)
  return [
    ...list('slack', botSlackApps(bot)),
    ...list('linear', botLinearWorkspaces(bot)),
    ...(bot.github ? [{ code: 'github' as const }] : []),
    ...(bot.google ? [{ code: 'google' as const }] : []),
    ...list('discord', botDiscordServers(bot)),
    ...list('teams', botTeamsCompanies(bot)),
    ...list('telegram', botTelegramBots(bot)),
    ...list('lark', botLarkApps(bot)),
    ...named('tool-keys', tools),
    ...named('projects', projects),
    ...named('event-automations', automations.eventNames),
    ...named('computer-automations', automations.boundNames),
    ...named('workspaces', input.home.workspaces),
    ...list(
      'shares',
      [...(bot.shares ?? []), ...automations.teammateNames],
      automations.teammateNames
    ),
    ...named(
      'other-chats',
      otherChats.map((record) => record.conversationName ?? record.provider)
    )
  ]
}

export async function checkBotMoveSource(
  runtime: OrcaRuntimeService,
  bot: Bot,
  targetPlatform: string
): Promise<{
  problems: BotMoveProblem[]
  contents: BotMoveContents
  leftovers: BotMoveLeftover[]
}> {
  const homeFolder = botHomeFolder(bot)
  const [home, chats, items, workers] = await Promise.all([
    readBotMoveHome(homeFolder),
    readBotMoveTranscripts(runtime, bot),
    runtime.parts.bots.botItems.store().exportMoveRows(bot.id),
    runtime.parts.bots.botWork.listActive(bot.id)
  ])
  const unpushed: string[] = []
  for (const folder of home.workspaces) {
    if (await hasUnpushedWork(join(homeFolder, folder))) {
      unpushed.push(folder)
    }
  }
  const running = workers.filter((worker) => worker.state === 'working').map(({ title }) => title)
  const paths = [...home.entries, ...chats.flatMap((chat) => chat.files)].flatMap(
    (entry) => entry.sourcePath ?? []
  )
  const bytes = await totalBytes(paths)
  const problems: BotMoveProblem[] = [
    ...(bot.move ? [{ code: 'already-moving' as const, side: 'from' as const }] : []),
    ...(running.length
      ? [{ code: 'workers-running' as const, side: 'from' as const, names: running }]
      : []),
    ...(unpushed.length
      ? [{ code: 'unpushed-workspaces' as const, side: 'from' as const, names: unpushed }]
      : []),
    ...(home.secrets.length
      ? [{ code: 'secrets-in-home' as const, side: 'from' as const, names: home.secrets }]
      : []),
    ...(bytes > BOT_MOVE_PACKAGE_MAX_BYTES
      ? [{ code: 'too-large' as const, side: 'from' as const }]
      : [])
  ]
  const { carried } = readBotMoveAutomations(runtime, bot, targetPlatform)
  return {
    problems,
    contents: {
      bytes,
      chats: chats.length,
      items: items.items.length,
      automations: carried.length
    },
    leftovers: await botMoveLeftovers(runtime, bot, {
      home,
      carriedChats: new Set(chats.map((chat) => chat.sessionId)),
      targetPlatform
    })
  }
}
