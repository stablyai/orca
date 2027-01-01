import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import { isBotAgent, type Bot } from '#shared/bot-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { botLaunchFromChoices, BotLaunchSchema } from '#shared/bots/chats/bot-launch'
import type { AgentSessionRecordStore } from '../runtime/agent-session/records/agent-session-record-store'
import {
  botAutomationSetup,
  botHomeSwitchKey,
  botOnSetup
} from '#shared/bots/settings/bot-agent-setup'
import { botsBlockedByTeam } from '../bots/access/bot-team-policy'
import {
  AUTOMATION_RUN_FAILURE_COPY,
  automationRunFailure,
  type AutomationRunFailure
} from '#shared/automations/history/automation-run-failure-copy'

export type AutomationBotRunTarget = {
  ok: true
  cwd: string
  bot: Bot
  /** Original `bot.agent` when a cross-agent `agentSetup` overrode `bot.agent` for this run. */
  sourceBotAgent?: Bot['agent']
  /** The bot's folder as a workspace key, which run history records. */
  workspaceId: string
  runsIn: AutomationBotTarget['runsIn']
}

type BotTargetStore = {
  getSettings: () => Pick<GlobalSettings, 'botsEnabled'>
  getBots: () => Bot[]
  getFolderWorkspaces: () => FolderWorkspace[]
}

// Skip coalescing keys on exact error text.
export const BOT_FOLDER_MISSING = AUTOMATION_RUN_FAILURE_COPY.botFolderMissing

export function resolveBotAutomationRunTarget(
  store: BotTargetStore,
  target: AutomationBotTarget
): AutomationBotRunTarget | ({ ok: false } & AutomationRunFailure) {
  if (botsBlockedByTeam()) {
    return { ok: false, ...automationRunFailure('botsOffByTeam') }
  }
  if (store.getSettings().botsEnabled === false) {
    return { ok: false, ...automationRunFailure('botsOff') }
  }
  const bot = store.getBots().find((entry) => entry.id === target.botId)
  if (!bot) {
    return { ok: false, ...automationRunFailure('botMissing') }
  }
  // Paused first: a folder deleted while paused is told once the bot is unpaused, not folded into a quiet skip.
  if (bot.paused) {
    return { ok: false, ...automationRunFailure('botPaused', { bot: bot.name }) }
  }
  const folder = store.getFolderWorkspaces().find((entry) => entry.id === bot.folderWorkspaceId)
  if (!folder) {
    return { ok: false, ...automationRunFailure('botFolderMissing') }
  }
  const setup = botAutomationSetup(target, bot)
  return {
    ok: true,
    cwd: folder.folderPath,
    // The run starts on the automation's own setup when it has one; the bot's identity stays.
    bot: setup.own ? botOnSetup(bot, setup) : bot,
    ...(setup.own && setup.agent !== bot.agent ? { sourceBotAgent: bot.agent } : {}),
    workspaceId: folderWorkspaceKey(folder.id),
    runsIn: target.runsIn
  }
}

// Home consumes a staged choice before the bot saves its new default. Follow it across both writes.
export function botForFreshRun(
  { bot, workspaceId }: Pick<AutomationBotRunTarget, 'bot' | 'workspaceId'>,
  store: AgentSessionRecordStore | undefined
): Bot {
  const id = bot.chatSessionId
  const home = id && store && !store.deletedChats.hasSession(id) ? store.getRecord(id) : null
  if (home?.location.workspaceId !== workspaceId || !home.confirmedHomeKey) {
    return bot
  }
  const pick = home.stagedTargetSelection
  const agent = pick?.agent ?? home.provider
  if (
    home.confirmedHomeKey !== botHomeSwitchKey(bot, agent) ||
    (!pick && agent === bot.chatAgent) ||
    !isBotAgent(agent)
  ) {
    return bot
  }
  const launch = botLaunchFromChoices({ options: pick ? pick.options : home.options })
  return botOnSetup(bot, { agent, launch: launch && BotLaunchSchema.safeParse(launch).data })
}
