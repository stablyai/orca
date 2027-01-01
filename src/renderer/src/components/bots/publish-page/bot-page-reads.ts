// What a bot's public page is built from, each read once from the bot's own host. A read that can't tell
// throws, so the page never shows a guess.
import { callBotRpc, type BotRef } from '@/lib/bot-hosts'
import type { BotPageCounts } from '@/lib/bots/publish-page/bot-page-html'
import { parseBotAvatar } from '#shared/bot-avatar'
import {
  botDiscordServers,
  botLarkApps,
  botLarkServiceName,
  botLinearWorkspaces,
  botPluginAccounts,
  botSlackApps,
  botTeamsCompanies,
  botTelegramBots,
  type Bot
} from '#shared/bot-types'
import { wornBotOutfit } from '#shared/bots/avatars/bot-avatar-outfit'
import { botToolAppsOf } from '#shared/bots/connectors/bot-connector-entries'
import { isOpenBotItemStatus } from '#shared/bots/items/bot-items'
import { composioAppName } from '#shared/composio/composio-curated-apps'
import { readBotUploadSrc } from '../avatars/bot-avatar-image'
import { drawBotSlackIcon } from '../connectors/bot-slack-icon-raster'

/** Twice the page's 64 px picture, for sharp screens. */
const PICTURE_SIZE = 128

export async function readBotPageItems(
  bot: BotRef
): Promise<{ counts: BotPageCounts; openTitles: string[] }> {
  const { counts, items } = await callBotRpc(bot, 'bots.items.owner.list', {
    botId: bot.id,
    everyone: true,
    summary: true,
    closedLimit: 1
  })
  // The host names only the statuses it has items in; with items and no counts, it counted nothing.
  if (items.length > 0 && Object.keys(counts).length === 0) {
    throw new Error('bot_page_counts_missing')
  }
  return {
    counts: {
      working: counts.working ?? 0,
      waiting: counts.waiting ?? 0,
      needsYou: counts.needs_you ?? 0,
      done: counts.done ?? 0
    },
    openTitles: items.filter((item) => isOpenBotItemStatus(item.status)).map((item) => item.title)
  }
}

/** The names of its automations that are on. */
export async function readBotPageAutomations(bot: BotRef): Promise<string[]> {
  const { activity } = await callBotRpc(bot, 'bots.activity', { botId: bot.id })
  return activity.automations.flatMap(({ automation }) =>
    automation.enabled ? [automation.name] : []
  )
}

/** The apps it signed in to beyond its own connectors. A tool added by address is left out, since its
 *  name and address are the owner's own words. */
export async function readBotPageApps(bot: BotRef): Promise<string[]> {
  const params = { botId: bot.id }
  const [tools, composio] = await Promise.all([
    callBotRpc(bot, 'bots.tools.list', params),
    callBotRpc(bot, 'bots.composio.status', params)
  ])
  if (composio.key === 'unreadable') {
    throw new Error('bot_page_composio_key_unreadable')
  }
  // Without a working key none of its Composio apps is connected.
  const signIns =
    composio.key === 'ok'
      ? (await callBotRpc(bot, 'bots.composio.connections', params)).connections
      : []
  return [
    ...signIns.flatMap(({ app, name, status }) =>
      status === 'active' ? [composioAppName(app, name)] : []
    ),
    ...botToolAppsOf(tools.own, {}).flatMap(({ app, tool }) =>
      app && !tool.keyMissing && (!tool.signIn || tool.signIn.state === 'signed-in')
        ? [app.name]
        : []
    )
  ]
}

/** Its connectors by service alone: a workspace or account name could name a person. */
export function botPageConnectors(bot: Bot): string[] {
  return [
    ...(botSlackApps(bot).length > 0 ? ['Slack'] : []),
    ...(botLinearWorkspaces(bot).length > 0 ? ['Linear'] : []),
    ...(bot.github ? ['GitHub'] : []),
    ...(botDiscordServers(bot).length > 0 ? ['Discord'] : []),
    ...(botTeamsCompanies(bot).length > 0 ? ['Microsoft Teams'] : []),
    ...(botTelegramBots(bot).length > 0 ? ['Telegram'] : []),
    ...botLarkApps(bot).map(botLarkServiceName),
    ...(bot.google ? ['Google'] : []),
    ...botPluginAccounts(bot).map((account) => account.appName)
  ]
}

/** The emoji a bot from before mascots shows as its picture. */
export function botPageEmoji(avatar: Bot['avatar']): string | null {
  const parsed = parseBotAvatar(avatar)
  return parsed?.kind === 'emoji' ? parsed.emoji : null
}

type PictureBot = BotRef & Pick<Bot, 'avatar' | 'avatarColor' | 'avatarOutfit'>

/** The picture as a small PNG data URL; null shows the emoji or initial instead. */
export async function readBotPagePicture(bot: PictureBot): Promise<string | null> {
  const parsed = parseBotAvatar(bot.avatar)
  try {
    if (parsed?.kind === 'upload') {
      const src = await readBotUploadSrc(bot, parsed.version)
      return src ? await shrunkPicture(src) : null
    }
    if (parsed?.kind === 'mascot') {
      const png = await drawBotSlackIcon(
        parsed.id,
        bot.avatarColor ?? null,
        wornBotOutfit(bot.avatarOutfit)
      )
      return png ? await shrunkPicture(`data:image/png;base64,${png}`) : null
    }
  } catch (error) {
    console.error('Failed to draw a bot page picture:', error)
  }
  return null
}

// Redrawn, so the page carries only pixels and none of the file's own metadata.
async function shrunkPicture(src: string): Promise<string | null> {
  const image = new Image()
  image.src = src
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = PICTURE_SIZE
  canvas.height = PICTURE_SIZE
  const context = canvas.getContext('2d')
  if (!context) {
    return null
  }
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, 0, 0, PICTURE_SIZE, PICTURE_SIZE)
  return canvas.toDataURL('image/png')
}
