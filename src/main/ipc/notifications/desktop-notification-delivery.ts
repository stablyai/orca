import { nativeImage, type NativeImage } from 'electron'
import { isBotAvatarImage, parseBotAvatar } from '../../../shared/bot-avatar'
import type { Bot } from '../../../shared/bot-types'
import type { BotLookupIndex } from '../../../shared/bots/bot-lookup-index'
import type { NotificationDispatchResult } from '../../../shared/notifications/notification-settings-types'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { NotificationDeliveryDependencies } from '../../notifications/notification-delivery-service'
import { translateMain } from '../../i18n/main-i18n'
import type { createAnnouncedNotificationRegistry } from '../../notifications/announced-notification-registry'
import {
  automationLabelForNotification,
  botForDesktopNotification
} from './bot-notification-context'
import { deliverNativeNotification } from './native-notification-delivery'
import { buildBotNotificationOptions } from './notification-options'
import { resolveNotificationWorkspace } from './notification-owner-routing'

const mascotFiles = import.meta.glob<string>('../../../shared/bot-mascots/??.webp', {
  eager: true,
  import: 'default',
  query: '?asset&asarUnpack'
})

const AVATAR_EDGE = 128

function readNotificationAvatar(
  bot: Bot,
  runtime?: OrcaRuntimeService
): Promise<NativeImage | null> | null {
  const avatar = parseBotAvatar(bot.avatar)
  if (avatar?.kind === 'upload' && runtime) {
    return runtime.bots.readAvatarImage(bot.id).then((bytes) => {
      if (!bytes || !isBotAvatarImage(bytes)) {
        return null
      }
      const icon = nativeImage.createFromBuffer(bytes)
      return icon.isEmpty() ? null : icon.resize({ width: AVATAR_EDGE, height: AVATAR_EDGE })
    })
  }
  if (avatar?.kind === 'mascot' && process.platform === 'darwin') {
    const filename = mascotFiles[`../../../shared/bot-mascots/${avatar.id}.webp`]
    if (filename) {
      return nativeImage.createThumbnailFromPath(filename, {
        width: AVATAR_EDGE,
        height: AVATAR_EDGE
      })
    }
  }
  return null
}

export function createDesktopNotificationDelivery(
  store: Pick<Store, 'getAutomationRunsSnapshot'>,
  runtime: OrcaRuntimeService | undefined,
  botLookup: Pick<BotLookupIndex<Bot>, 'byHome'>,
  announced: Pick<
    ReturnType<typeof createAnnouncedNotificationRegistry>,
    'wasRead' | 'promptWasSettled'
  >
): NotificationDeliveryDependencies['deliverNative'] {
  return (args, notificationOptions, settings) => {
    const bot = botForDesktopNotification(
      args,
      () => resolveNotificationWorkspace(args, runtime),
      botLookup
    )
    if (!bot) {
      return deliverNativeNotification(args, notificationOptions, settings, runtime)
    }
    const task = automationLabelForNotification(args, store.getAutomationRunsSnapshot())
    const options = {
      ...notificationOptions,
      ...buildBotNotificationOptions(args, bot.name, task, translateMain)
    }
    const pendingAvatar = readNotificationAvatar(bot, runtime)
    if (!pendingAvatar) {
      return deliverNativeNotification(args, options, settings, runtime)
    }
    return pendingAvatar
      .catch(() => null)
      .then((icon): NotificationDispatchResult | Promise<NotificationDispatchResult> => {
        if (args.viewedPrompt ? announced.promptWasSettled(args) : announced.wasRead(args)) {
          return { delivered: false, reason: 'already-read' }
        }
        const withIcon = icon && !icon.isEmpty() ? { ...options, icon } : options
        return deliverNativeNotification(args, withIcon, settings, runtime)
      })
  }
}
