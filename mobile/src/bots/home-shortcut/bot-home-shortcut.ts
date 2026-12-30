import { Image, type ImageSourcePropType } from 'react-native'
import {
  OrcaHomeShortcuts,
  type HomeShortcut,
  type HomeShortcutIcon,
  type HomeShortcutLayer,
  type OrcaHomeShortcutsModule,
  type PinnedHomeShortcut
} from '../../../modules/orca-home-shortcuts/src/index'
import { isUploadAvatar, parseBotAvatar } from '../../../../src/shared/bot-avatar'
import { formatBotDeepLink } from '../../../../src/shared/bot-deep-link'
import {
  DEFAULT_BOT_AVATAR_COLOR,
  isDarkBotAvatarColor
} from '../../../../src/shared/bots/avatars/bot-avatar-color'
import { botFallback } from '../../../../src/shared/bots/avatars/bot-avatar-fallback'
import { wornBotOutfit } from '../../../../src/shared/bots/avatars/bot-avatar-outfit'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { loadHostCatalog } from '../../host-catalog/host-store'
import { readHostMethodReply } from '../../host-screen/sidebar-feed/host-sidebar-feed-operations'
import { decodeHostStatusReply, readHostStatusReply } from '../../query/host-status-query'
import { paletteForScheme } from '../../theme/mobile-theme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import {
  relaysToServers,
  scopeRpcClientToExecutionHost
} from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
import { hostBotsKey, readHostBots } from '../core/host-bots-read'
import { botAvatarRead, type PhoneBot } from '../core/host-bots-operations'
import { mobileBotMascotAsset, mobileBotMascotRimAsset } from '../avatars/mobile-bot-mascot-assets'
import {
  mobileBotOutfitAsset,
  mobileBotOutfitReplacesPicture,
  OUTFIT_SHEET_COLUMNS,
  OUTFIT_SHEET_ROWS
} from '../avatars/mobile-bot-outfit-assets'

const WHOLE_FACE = { left: 0, top: 0, width: 1, height: 1 }

function lookOf(bot: PhoneBot): string {
  // A picture or outfit this app can't draw counts as none, so an app update that can redraws the icon.
  const avatar = parseBotAvatar(bot.avatar) ? bot.avatar : null
  const outfit = wornBotOutfit(bot.avatarOutfit)
  return JSON.stringify([bot.name, avatar, bot.avatarColor ?? null, outfit])
}

function bundled(source: ImageSourcePropType, place = WHOLE_FACE): HomeShortcutLayer {
  const uri = Image.resolveAssetSource(source)?.uri
  if (!uri) {
    throw new Error('the app does not bundle this bot’s picture')
  }
  return { uri, ...place }
}

async function readUploadedPicture(
  client: RpcClient,
  botId: string,
  options?: SendRequestOptions
): Promise<string | null> {
  const read = readHostMethodReply(
    await botAvatarRead.request(client, { botId }, options),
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

async function readBots(
  client: RpcClient,
  host: BotShortcutHost,
  options?: SendRequestOptions
): Promise<HostBots | null> {
  const local = host.executionHost === LOCAL_EXECUTION_HOST_ID
  if (!local) {
    const failWhenDisconnected = options?.failWhenDisconnected
    const reply = await readHostStatusReply(client, { failWhenDisconnected })
    const status = decodeHostStatusReply(reply)?.status
    if (!relaysToServers(client, status?.capabilities ?? [])) {
      return null
    }
  }
  const scoped = local ? client : scopeRpcClientToExecutionHost(client, host.executionHost)
  const read = await readHostBots(
    scoped,
    hostBotsKey(host.pairedHostId, host.executionHost),
    options
  )
  return read.kind === 'bots' ? { client: scoped, bots: read.bots } : null
}

const turns = new Map<string, Promise<unknown>>()

/** Runs work that shares a key one at a time, in the order it was asked for. */
function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
  const turn = (turns.get(key) ?? Promise.resolve()).then(work)
  turns.set(
    key,
    turn.catch(() => {})
  )
  return turn
}

// Never held over a request: one to a computer that is reconnecting waits without limit.
const DRAWING = 'drawing'

async function shortcutOf(
  client: RpcClient,
  host: BotShortcutHost,
  bot: PhoneBot,
  options?: SendRequestOptions
): Promise<HomeShortcut> {
  const png = isUploadAvatar(bot.avatar) ? await readUploadedPicture(client, bot.id, options) : null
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
  const shortcuts = OrcaHomeShortcuts
  if (!shortcuts || !canPinBotShortcuts()) {
    return false
  }
  // A tap that waited for the connection would open the launcher's prompt long after it.
  const options = { failWhenDisconnected: true }
  const read = await readBots(client, host, options)
  const bot = read?.bots.find(({ id }) => id === botId)
  if (!read || !bot) {
    throw new Error('the computer does not list this bot')
  }
  const shortcut = await shortcutOf(read.client, host, bot, options)
  const requested = await inTurn(DRAWING, () => shortcuts.requestPin(shortcut))
  // The user shouldn't wait behind a refresh, so one that drew a newer look meanwhile is redone.
  void refreshBotShortcuts(client, host.pairedHostId).catch(warnNotUpdated)
  return requested
}

const warnNotUpdated = (error: unknown) =>
  console.warn('[bot-home-shortcut] could not update a pinned bot', error)

const isSamePin = (a: PinnedHomeShortcut, b: PinnedHomeShortcut) =>
  a.look === b.look && a.pairedHostId === b.pairedHostId && a.executionHost === b.executionHost

async function redrawPinned(
  shortcuts: OrcaHomeShortcutsModule,
  client: RpcClient,
  host: BotShortcutHost
): Promise<void> {
  // A computer removed and paired again has a new id, so a removed one's icons go to whichever lists the bot.
  const paired = new Set((await loadHostCatalog()).map(({ id }) => id))
  const pinned = (await shortcuts.pinned()).filter(
    ({ pairedHostId, executionHost }) =>
      executionHost === host.executionHost &&
      (pairedHostId === host.pairedHostId || !paired.has(pairedHostId))
  )
  // Nobody asked for this: it must not wake a server the desktop let sleep, or keep one in use.
  const options =
    host.executionHost === LOCAL_EXECUTION_HOST_ID ? undefined : { envelope: { idlePassive: true } }
  const read = pinned.length > 0 ? await readBots(client, host, options) : null
  if (!read) {
    return
  }
  for (const shortcut of pinned) {
    const bot = read.bots.find(({ id }) => id === shortcut.id)
    const isCurrent = (look: string) =>
      look === shortcut.look && shortcut.pairedHostId === host.pairedHostId
    if (!bot || isCurrent(lookOf(bot))) {
      continue
    }
    try {
      const next = await shortcutOf(read.client, host, bot, options)
      if (!isCurrent(next.look)) {
        await inTurn(DRAWING, async () => {
          // A pin, or another computer that lists the bot, may have redrawn it meanwhile.
          const now = (await shortcuts.pinned()).find(({ id }) => id === shortcut.id)
          if (now && isSamePin(now, shortcut)) {
            await shortcuts.update(next)
          }
        })
      }
    } catch (error) {
      warnNotUpdated(error)
    }
  }
}

/** Redraws the bots pinned from this paired computer, or a server it relays, whose name or picture
 *  changed. Reads nothing without one, and leaves a deleted bot's icon: its link says it is gone. */
export async function refreshBotShortcuts(client: RpcClient, pairedHostId: string): Promise<void> {
  const shortcuts = OrcaHomeShortcuts
  const pinned = (await shortcuts?.pinned()) ?? []
  if (!shortcuts || pinned.length === 0) {
    return
  }
  const executionHosts = [...new Set(pinned.map(({ executionHost }) => executionHost))]
  await Promise.all(
    executionHosts.map((executionHost) => {
      const host = { pairedHostId, executionHost }
      return inTurn(hostBotsKey(pairedHostId, executionHost), () =>
        redrawPinned(shortcuts, client, host)
      ).catch(warnNotUpdated)
    })
  )
}
