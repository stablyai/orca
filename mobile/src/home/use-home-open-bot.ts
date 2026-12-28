import { useCallback, type RefObject } from 'react'
import { Alert } from 'react-native'
import { useRouter } from 'expo-router'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { botGroupRouteHref } from '../bots/bot-group-room-host'
import { holdsStoredBotHomeChat } from '../bots/chats/stored-bot-home-chat'
import { useOpenBotHome } from '../bots/chats/use-open-bot-home'
import type { HomeBotRow } from './bots/home-bot-rows'

/** Opens a Home bot row: its home chat (or a named pane), its group room, or a shared agent's page. */
export function useHomeOpenBot(
  // The newest bot tap: an older one, or one Home was left during, opens nothing once its store read lands.
  botTap: RefObject<number>,
  onWaiting: (waiting: boolean) => void
): (row: HomeBotRow, paneKey?: string) => Promise<void> {
  const router = useRouter()
  const t = useMobileTranslation()
  const openBotHome = useOpenBotHome({ standalone: true })
  return useCallback(
    async (row: HomeBotRow, paneKey?: string) => {
      const tap = ++botTap.current
      onWaiting(false)
      if (row.kind === 'shared') {
        // A shared agent opens while its owner's computer is away: its page says so.
        router.push(
          `/h/${encodeURIComponent(row.pairedHostId)}/shared/${encodeURIComponent(row.environmentId)}`
        )
        return
      }
      if (row.offline) {
        const stored = row.kind === 'bot' && (await holdsStoredBotHomeChat(row, row.bot))
        if (tap !== botTap.current) {
          return
        }
        if (!stored) {
          Alert.alert(
            t('bots.list.cantReach', 'Can’t reach {{host}}. Its bots show when it’s back.', {
              host: row.hostLabel
            })
          )
          return
        }
      }
      if (row.kind === 'bot') {
        openBotHome(row, row.bot, {
          ...(row.offline ? { offline: true } : { paneKey }),
          onWaiting,
          current: () => tap === botTap.current
        })
      } else {
        router.push(botGroupRouteHref(row.pairedHostId, row.group.id, row.executionHost))
      }
    },
    [botTap, onWaiting, openBotHome, router, t]
  )
}
