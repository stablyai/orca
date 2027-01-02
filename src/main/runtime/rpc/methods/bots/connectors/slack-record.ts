// Local bot Slack app record writes, guarded against concurrent account switches and replacements.
import { outsideActiveRpcCall } from '../../../callers/active-call'
import {
  BOT_SLACK_DESKTOP_ERRORS,
  slackTeamState,
  type BotSlackResult,
  type ConnectorBotSlackStateResponse
} from '#shared/connector-bot-slack-contract'
import {
  BOT_MAX_CONNECTOR_WORKSPACES,
  botSlackApps,
  type Bot,
  type BotSlackApp,
  type BotSlackLink
} from '#shared/bot-types'
import { slackRows } from '#shared/bots/connectors/bot-slack-setup-teams'
import { CONNECT_ACCOUNT_CHANGED } from '#shared/connectors/connector-cloud-contract'
import type { RuntimeBotsPart } from '../../../../agent-session/runtime-bots-part'

function nextSlackApps(bot: Pick<Bot, 'slack' | 'slackApps'>, set: BotSlackApp): BotSlackApp[] {
  const apps = botSlackApps(bot)
  return apps.some((app) => app.teamId === set.teamId)
    ? apps.map((app) => (app.teamId === set.teamId ? { ...app, ...set } : app))
    : [...apps, set]
}

/** A workspace the bot is in again, or set up again, is no longer a removed one. */
function withoutRemoved(bot: Bot, teamIds: readonly string[]): Pick<Bot, 'slackRemoved'> {
  return bot.slackRemoved?.some((id) => teamIds.includes(id))
    ? { slackRemoved: bot.slackRemoved.filter((id) => !teamIds.includes(id)) }
    : {}
}

/** Whether `teamId` is new to the bot and past what the cloud is told of; one waiting for approval counts. */
export function pastSlackLimit(
  runtime: { parts: { bots: Pick<RuntimeBotsPart, 'records'> } },
  botId: string,
  teamId: string
): boolean {
  const bot = runtime.parts.bots.records.list().find((saved) => saved.id === botId)
  if (!bot || botSlackApps(bot).some((app) => app.teamId === teamId)) {
    return false
  }
  const others = slackRows(bot).teamIds.filter((id) => id !== teamId)
  return others.length >= BOT_MAX_CONNECTOR_WORKSPACES
}

type SlackRecordChange =
  | { set: BotSlackApp }
  | { pending: string; accountChanged: () => boolean }
  /** `before`: the bot as it was when the state was asked for. */
  | { added: readonly BotSlackApp[]; before: Bot; accountChanged: () => boolean }
  | {
      remove: string | undefined
      expected: readonly BotSlackLink[]
      account: string | null
      accountChanged: () => boolean
    }

export async function recordSlack(
  runtime: { parts: { bots: Pick<RuntimeBotsPart, 'records'> } },
  botId: string,
  change: SlackRecordChange
): Promise<BotSlackResult<undefined>> {
  let error: string | undefined
  try {
    await runtime.parts.bots.records.update(botId, (bot) => {
      if ('remove' in change) {
        if (change.accountChanged()) {
          error = CONNECT_ACCOUNT_CHANGED
          return null
        }
        const apps = botSlackApps(bot)
        const next = apps.filter((app) => {
          if (change.remove !== undefined && app.teamId !== change.remove) {
            return true
          }
          const inSnapshot = change.expected.some(
            (saved) =>
              saved.teamId === app.teamId &&
              saved.appId === app.appId &&
              (saved.ownerUserId ?? change.account) === (app.ownerUserId ?? change.account)
          )
          if (!inSnapshot) {
            error = BOT_SLACK_DESKTOP_ERRORS.failed
          }
          return !inSnapshot
        })
        const done =
          bot.slackPending !== undefined &&
          (change.remove === undefined || change.remove === bot.slackPending)
        if (next.length === apps.length && !done) {
          return null
        }
        const removed = apps.filter((app) => !next.includes(app)).map((app) => app.teamId)
        if (done && bot.slackPending) {
          removed.push(bot.slackPending)
        }
        return {
          slackApps: next,
          slackRemoved: [...new Set([...(bot.slackRemoved ?? []), ...removed])],
          ...(done ? { slackPending: undefined } : {})
        }
      }
      if ('pending' in change) {
        // Its app can be in the record already while Orca still adds the bot.
        const made = botSlackApps(bot).some((app) => app.teamId === change.pending)
        return made || bot.slackPending === change.pending || change.accountChanged()
          ? null
          : { slackPending: change.pending, ...withoutRemoved(bot, [change.pending]) }
      }
      if ('added' in change) {
        const { added, before } = change
        // A setup removed meanwhile stays removed.
        if (bot.slackPending !== before.slackPending || change.accountChanged()) {
          return null
        }
        const removedMeanwhile = (bot.slackRemoved ?? []).filter(
          (id) => !before.slackRemoved?.includes(id)
        )
        const skip = new Set([...botSlackApps(bot).map((app) => app.teamId), ...removedMeanwhile])
        const fresh = added.filter((app) => !skip.has(app.teamId))
        const slackApps = [...botSlackApps(bot), ...fresh]
        const done = slackApps.some((app) => app.teamId === bot.slackPending)
        return {
          slackApps,
          ...withoutRemoved(
            bot,
            fresh.map((app) => app.teamId)
          ),
          ...(done ? { slackPending: undefined } : {})
        }
      }
      const { set } = change
      return {
        slackApps: nextSlackApps(bot, set),
        ...withoutRemoved(bot, [set.teamId]),
        ...(bot.slackPending === set.teamId ? { slackPending: undefined } : {})
      }
    })
  } catch (cause) {
    if (!(cause instanceof Error && cause.message === 'bot_not_found')) {
      console.error('Failed to record the bot’s Slack app:', cause)
      error = BOT_SLACK_DESKTOP_ERRORS.failed
    }
  }
  return error === undefined ? { ok: true, value: undefined } : { ok: false, error }
}

/** Orca adds a bot in the cloud after its person allowed it, maybe with this app closed and in more
 *  than one workspace: the first read that shows its apps records them. */
export async function recordAddedSlack(
  runtime: { parts: { bots: Pick<RuntimeBotsPart, 'records'> } },
  before: Bot | undefined,
  state: BotSlackResult<ConnectorBotSlackStateResponse>,
  accountChanged: () => boolean
): Promise<void> {
  if (!before || !state.ok) {
    return
  }
  const { value } = state
  const has = new Set(botSlackApps(before).map((app) => app.teamId))
  // `allow`: a colleague's approval, which adds nothing for this account.
  const own = (value.viaOrca ?? []).flatMap(({ teamId, step }) => (step === 'allow' ? [] : teamId))
  const added = [...new Set([...own, ...(before.slackPending ? [before.slackPending] : [])])]
    .filter((teamId) => !has.has(teamId))
    .map((teamId) => slackTeamState(value, teamId))
    .flatMap((team) =>
      // The cloud goes on listing a removed app as created; installed means the bot is in Slack.
      team.state === 'installed' ||
      (team.state === 'created' && !before.slackRemoved?.includes(team.teamId))
        ? { appId: team.appId, teamId: team.teamId }
        : []
    )
  if (added.length > 0) {
    // Whoever reads this now is not who connected it.
    await outsideActiveRpcCall(() =>
      recordSlack(runtime, before.id, { added, before, accountChanged })
    )
  }
}
