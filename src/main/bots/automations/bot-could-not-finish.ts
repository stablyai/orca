// Bot news for its owner, through the runtime's owner notice (a banner and a phone push): a run that
// couldn't finish, and a person asking for access.
import type { Automation } from '#shared/automations/automation-definition'
import type { Bot } from '#shared/bot-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { OwnerNotice } from '../../runtime/push/notifications/runtime-mobile-notification-controller'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { BOT_FOLDER_MISSING } from '../../automations/bot-run-target'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { botOwnerNoticeText } from '../core/bot-owner-notice-copy'
import { isOwnerWork, workPersonOfAutomation } from '../team-share/work-person'

export type BotOwnerNotice = Pick<OwnerNotice, 'title' | 'body' | 'phone'>

export type BotOwnerNoticeDeps = {
  /** The runtime's owner notice: a banner and a phone push, under the notifications switch. */
  notify(notice: OwnerNotice): void
  /** Takes an item's earlier question down before a newer one is announced. */
  withdrawReplacedQuestion?: (itemUid: string) => void
  isOwnerAutomation?: (target: Automation['bot']) => boolean
}

export const BOT_COULD_NOT_FINISH_COPY = {
  title: (bot: string) => botOwnerNoticeText('couldNotFinish', { bot }),
  turnEnded: (automation: string) => botOwnerNoticeText('turnEnded', { automation }),
  notDelivered: (automation: string) => botOwnerNoticeText('notDelivered', { automation }),
  folderMissing: (automation: string) => botOwnerNoticeText('folderMissing', { automation }),
  sessionRefused: (automation: string) => botOwnerNoticeText('sessionRefused', { automation })
}

/** The runtime's owner notice, for every bot alert. */
export function runtimeBotOwnerNotice(runtime: OrcaRuntimeService): BotOwnerNoticeDeps {
  return {
    notify: (notice) => {
      if (
        notice.worktreeId &&
        runtime.parts.catalog.isWorkspaceNotificationMuted(notice.worktreeId)
      ) {
        return
      }
      runtime.dispatchOwnerNotice(notice, runtime.requireStore().getSettings().notifications)
    },
    withdrawReplacedQuestion: (uid) => runtime.botItems.withdrawReplacedQuestion(uid),
    isOwnerAutomation: (target) => isOwnerWork(workPersonOfAutomation(runtime, target))
  }
}

/** For a run that couldn't finish. A turn that ended passes phone: false, since its failed turn already pushed. */
export function notifyBotCouldNotFinish(
  deps: BotOwnerNoticeDeps,
  bot: Bot,
  automation: Pick<Automation, 'name'> & Partial<Pick<Automation, 'bot'>>,
  notice: BotOwnerNotice,
  sessionId?: string
): void {
  if (
    bot.paused ||
    !bot.notifications.couldNotFinish ||
    deps.isOwnerAutomation?.(automation.bot) === false
  ) {
    return
  }
  // The Home Chat opens on tap; with none yet, the bot's home does.
  const tapSession = sessionId ?? bot.chatSessionId
  deps.notify({
    id: `bot-could-not-finish:${bot.id}:${automation.name}`,
    ...notice,
    worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
    botId: bot.id,
    ...(tapSession
      ? {
          paneKey: chatPaneKey(tapSession)
        }
      : {})
  })
}

/**
 * A refused bot run's owner hears of it only when the bot can't run as set up: its folder is gone.
 * Paused, off, or removed bots skip quietly.
 */
export function botRunRefusalAlerts(
  deps: BotOwnerNoticeDeps,
  bots: () => readonly Bot[]
): (automation: Pick<Automation, 'name' | 'bot'>, error: string) => void {
  return (automation, error) => {
    const botId = automation.bot?.botId
    const bot = botId === undefined ? undefined : bots().find((entry) => entry.id === botId)
    if (bot && error === BOT_FOLDER_MISSING) {
      notifyBotCouldNotFinish(deps, bot, automation, {
        title: BOT_COULD_NOT_FINISH_COPY.title(bot.name),
        body: BOT_COULD_NOT_FINISH_COPY.folderMissing(automation.name)
      })
    }
  }
}

/** A run that never got its session: a launch step timed out, or Orca stopped before it started. */
export function botRunNotLaunchedAlerts(
  deps: BotOwnerNoticeDeps,
  bots: () => readonly Bot[]
): (automation: Pick<Automation, 'name' | 'bot'>) => void {
  return (automation) => {
    const botId = automation.bot?.botId
    const bot = botId === undefined ? undefined : bots().find((entry) => entry.id === botId)
    if (bot) {
      alertBotCouldNotStart(deps, bot, automation)
    }
  }
}

/** Its session refused the prompt or couldn't open, so no turn began. */
export function alertBotCouldNotStart(
  deps: BotOwnerNoticeDeps,
  bot: Bot,
  automation: Pick<Automation, 'name'> & Partial<Pick<Automation, 'bot'>>
): void {
  notifyBotCouldNotFinish(deps, bot, automation, {
    title: BOT_COULD_NOT_FINISH_COPY.title(bot.name),
    body: BOT_COULD_NOT_FINISH_COPY.sessionRefused(automation.name)
  })
}

export function runtimeBotRunRefusals(
  runtime: OrcaRuntimeService
): (automation: Pick<Automation, 'name' | 'bot'>, error: string) => void {
  return botRunRefusalAlerts(runtimeBotOwnerNotice(runtime), () => runtime.bots.list())
}

export function runtimeBotRunsNotLaunched(
  runtime: OrcaRuntimeService
): (automation: Pick<Automation, 'name' | 'bot'>) => void {
  return botRunNotLaunchedAlerts(runtimeBotOwnerNotice(runtime), () => runtime.bots.list())
}

/** The breaker muted an automation's scheduled runs; one notice a day, same id so it updates. */
export function runtimeBotRunsMuted(
  runtime: OrcaRuntimeService
): (automation: Pick<Automation, 'name' | 'bot'>, consecutiveFailures: number) => void {
  const deps = runtimeBotOwnerNotice(runtime)
  return (automation, _consecutiveFailures) => {
    const botId = automation.bot?.botId
    const bot = botId === undefined ? undefined : runtime.bots.list().find((b) => b.id === botId)
    if (bot) {
      notifyBotCouldNotFinish(deps, bot, automation, {
        title: BOT_COULD_NOT_FINISH_COPY.title(bot.name),
        body: botOwnerNoticeText('runsMuted', { automation: automation.name })
      })
    }
  }
}
