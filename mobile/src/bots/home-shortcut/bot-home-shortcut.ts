import { Image, type ImageSourcePropType } from 'react-native'
import {
  OrcaHomeShortcuts,
  type HomeShortcut,
  type HomeShortcutIcon,
  type HomeShortcutLayer
} from '../../../modules/orca-home-shortcuts/src/index'
import { isUploadAvatar, parseBotAvatar } from '../../../../src/shared/bot-avatar'
import { formatBotDeepLink } from '../../../../src/shared/bot-deep-link'
import {
  DEFAULT_BOT_AVATAR_COLOR,
  isDarkBotAvatarColor
} from '../../../../src/shared/bots/bot-avatar-color'
import { botFallback } from '../../../../src/shared/bots/bot-avatar-fallback'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { loadHostCatalog } from '../../host-catalog/host-store'
import { readHostMethodReply } from '../../host-screen/sidebar-feed/host-sidebar-feed-operations'
import { decodeHostStatusReply, readHostStatusReply } from '../../query/host-status-query'
import { paletteForScheme } from '../../theme/mobile-theme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  relaysToServers,
  scopeRpcClientToExecutionHost
} from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
import { hostBotsKey, readHostBots } from '../host-bots-read'
import { botAvatarRead, type PhoneBot } from '../host-bots-operations'
import { mobileBotMascotAsset, mobileBotMascotRimAsset } from '../mobile-bot-mascot-assets'
import {
  mobileBotOutfitAsset,
  mobileBotOutfitReplacesPicture,
  OUTFIT_SHEET_COLUMNS,
  OUTFIT_SHEET_ROWS
} from '../mobile-bot-outfit-assets'

const WHOLE_FACE = { left: 0, top: 0, width: 1, height: 1 }

// Refreshes and pins overlap: per bot, one that read it earlier must not draw over a later one.
let reads = 0
const latestRead = new Map<string, number>()

function lookOf(bot: PhoneBot): string {
  // A picture this app can't draw counts as none, so an app update that can draw it redraws the icon.
  const avatar = parseBotAvatar(bot.avatar) ? bot.avatar : null
  return JSON.stringify([bot.name, avatar, bot.avatarColor ?? null, bot.avatarOutfit ?? null])
}

function bundled(source: ImageSourcePropType, place = WHOLE_FACE): HomeShortcutLayer {
  const uri = Image.resolveAssetSource(source)?.uri
  if (!uri) {
    throw new Error('the app does not bundle this bot’s picture')
  }
  return { uri, ...place }
}

async function readUploadedPicture(client: RpcClient, botId: string): Promise<string | null> {
  const read = readHostMethodReply(
    await botAvatarRead.request(client, { botId }),
    botAvatarRead.interpret
  )
  if (read.kind !== 'answered') {
    throw new Error('the bot’s picture could not be read')
  }
  return read.value.png
}

/** The bot's face as `MobileBotAvatar` draws it, in dark: a pinned icon can't follow the app's theme. */
function iconOf(bot: PhoneBot, png: string | null): HomeShortcutIcon {
  const colors = paletteForScheme('dark')
  const avatar = mobileBotAvatarSource(bot)
  if (avatar.kind === 'mascot') {
    const { id, outfit, color = DEFAULT_BOT_AVATAR_COLOR } = avatar
    const layers: HomeShortcutLayer[] = []
    if (isDarkBotAvatarColor(color)) {
      layers.push(bundled(mobileBotMascotRimAsset(id)))
    }
    if (!outfit || !mobileBotOutfitReplacesPicture(outfit)) {
      layers.push(bundled(mobileBotMascotAsset(id)))
    }
    if (outfit) {
      const { sheet, left, top } = mobileBotOutfitAsset(outfit, id)
      const size = { width: OUTFIT_SHEET_COLUMNS, height: OUTFIT_SHEET_ROWS }
      layers.push(bundled(sheet, { left, top, ...size }))
    }
    return { background: color, layers }
  }
  return png
    ? {
        background: colors.bgRaised,
        layers: [{ uri: `data:image/png;base64,${png}`, ...WHOLE_FACE }]
      }
    : {
        background: colors.bgRaised,
        layers: [],
        text: { value: botFallback(bot), color: colors.textSecondary }
      }
}

/** One computer as this phone reaches it: a paired one, or a server it relays. */
export type BotShortcutHost = { pairedHostId: string; executionHost: ExecutionHostId }

type HostBots = { client: RpcClient; bots: readonly PhoneBot[] }

async function readBots(client: RpcClient, host: BotShortcutHost): Promise<HostBots | null> {
  const local = host.executionHost === LOCAL_EXECUTION_HOST_ID
  if (!local) {
    const status = decodeHostStatusReply(await readHostStatusReply(client))?.status
    if (!relaysToServers(client, status?.capabilities ?? [])) {
      return null
    }
  }
  const scoped = local ? client : scopeRpcClientToExecutionHost(client, host.executionHost)
  const read = await readHostBots(scoped, hostBotsKey(host.pairedHostId, host.executionHost))
  return read.kind === 'bots' ? { client: scoped, bots: read.bots } : null
}

async function shortcutOf(
  client: RpcClient,
  host: BotShortcutHost,
  bot: PhoneBot
): Promise<HomeShortcut> {
  const png = isUploadAvatar(bot.avatar) ? await readUploadedPicture(client, bot.id) : null
  // An upload the computer couldn't read is drawn, and remembered, as none: the next refresh retries.
  const drawn = isUploadAvatar(bot.avatar) && !png ? { ...bot, avatar: null } : bot
  return {
    ...host,
    id: bot.id,
    look: lookOf(drawn),
    label: bot.name,
    url: formatBotDeepLink({ botId: bot.id }),
    icon: iconOf(drawn, png)
  }
}

export function canPinBotShortcuts(): boolean {
  return OrcaHomeShortcuts?.isPinSupported() === true
}

/** Asks the launcher to pin the bot, read afresh as it may have just been renamed; false when the
 *  launcher takes no request. */
export async function pinBotShortcut(
  client: RpcClient,
  host: BotShortcutHost,
  botId: string
): Promise<boolean> {
  if (!OrcaHomeShortcuts || !canPinBotShortcuts()) {
    return false
  }
  const read = await readBots(client, host)
  const bot = read?.bots.find(({ id }) => id === botId)
  if (!read || !bot) {
    throw new Error('the computer does not list this bot')
  }
  const shortcut = await shortcutOf(read.client, host, bot)
  latestRead.set(bot.id, ++reads)
  return OrcaHomeShortcuts.requestPin(shortcut)
}

const warnNotUpdated = (error: unknown) =>
  console.warn('[bot-home-shortcut] could not update a pinned bot', error)

/** Redraws the bots pinned from this paired computer, or a server it relays, whose name or picture
 *  changed. Reads nothing without one, and leaves a deleted bot's icon: its link says it is gone. */
export async function refreshBotShortcuts(client: RpcClient, pairedHostId: string): Promise<void> {
  const shortcuts = OrcaHomeShortcuts
  if (!shortcuts || (await shortcuts.pinned()).length === 0) {
    return
  }
  // A computer removed and paired again has a new id, so a removed one's icons go to whichever lists the bot.
  const paired = new Set((await loadHostCatalog()).map(({ id }) => id))
  const readPinned = async () =>
    (await shortcuts.pinned()).filter(
      (shortcut) => shortcut.pairedHostId === pairedHostId || !paired.has(shortcut.pairedHostId)
    )
  for (const executionHost of new Set((await readPinned()).map((pin) => pin.executionHost))) {
    const host = { pairedHostId, executionHost }
    const order = ++reads
    const isOutdated = (botId: string) => (latestRead.get(botId) ?? 0) > order
    const read = await readBots(client, host).catch(warnNotUpdated)
    if (!read) {
      continue
    }
    // Read again: another refresh or pin may have redrawn them while the bots loaded.
    const pinned = (await readPinned()).filter(
      (shortcut) => shortcut.executionHost === executionHost && !isOutdated(shortcut.id)
    )
    pinned.forEach(({ id }) => latestRead.set(id, order))
    for (const shortcut of pinned) {
      const bot = read.bots.find(({ id }) => id === shortcut.id)
      const isCurrent = (look: string) =>
        look === shortcut.look && shortcut.pairedHostId === pairedHostId
      if (!bot || isCurrent(lookOf(bot))) {
        continue
      }
      try {
        const next = await shortcutOf(read.client, host, bot)
        if (!isOutdated(bot.id) && !isCurrent(next.look)) {
          await shortcuts.update(next)
        }
      } catch (error) {
        warnNotUpdated(error)
      }
    }
  }
}
