import { Image, type ImageSourcePropType } from 'react-native'
import {
  OrcaHomeShortcuts,
  type HomeShortcut,
  type HomeShortcutIcon,
  type HomeShortcutLayer
} from '../../../modules/orca-home-shortcuts/src/index'
import { isUploadAvatar } from '../../../../src/shared/bot-avatar'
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
import { readHostMethodReply } from '../../host-screen/sidebar-feed/host-sidebar-feed-operations'
import { paletteForScheme } from '../../theme/mobile-theme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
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

function lookOf(bot: PhoneBot): string {
  return JSON.stringify([bot.name, bot.avatar, bot.avatarColor ?? null, bot.avatarOutfit ?? null])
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
async function iconOf(client: RpcClient, bot: PhoneBot): Promise<HomeShortcutIcon> {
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
  const png = isUploadAvatar(bot.avatar) ? await readUploadedPicture(client, bot.id) : null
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
  const scoped =
    host.executionHost === LOCAL_EXECUTION_HOST_ID
      ? client
      : scopeRpcClientToExecutionHost(client, host.executionHost)
  const read = await readHostBots(scoped, hostBotsKey(host.pairedHostId, host.executionHost))
  return read.kind === 'bots' ? { client: scoped, bots: read.bots } : null
}

async function shortcutOf(
  client: RpcClient,
  host: BotShortcutHost,
  bot: PhoneBot
): Promise<HomeShortcut> {
  return {
    ...host,
    id: bot.id,
    look: lookOf(bot),
    label: bot.name,
    url: formatBotDeepLink({ botId: bot.id }),
    icon: await iconOf(client, bot)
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
  return OrcaHomeShortcuts.requestPin(await shortcutOf(read.client, host, bot))
}

/** Redraws the bots pinned from this paired computer, or a server it relays, whose name or picture
 *  changed. Reads nothing without one, and leaves a deleted bot's icon: its link says it is gone. */
export async function refreshBotShortcuts(client: RpcClient, pairedHostId: string): Promise<void> {
  if (!OrcaHomeShortcuts) {
    return
  }
  const pinned = (await OrcaHomeShortcuts.pinned()).filter(
    (shortcut) => shortcut.pairedHostId === pairedHostId
  )
  for (const executionHost of new Set(pinned.map((shortcut) => shortcut.executionHost))) {
    const host = { pairedHostId, executionHost }
    const read = await readBots(client, host)
    for (const shortcut of pinned) {
      const bot = read?.bots.find(({ id }) => id === shortcut.id)
      if (
        read &&
        bot &&
        shortcut.executionHost === executionHost &&
        shortcut.look !== lookOf(bot)
      ) {
        await OrcaHomeShortcuts.update(await shortcutOf(read.client, host, bot))
      }
    }
  }
}
