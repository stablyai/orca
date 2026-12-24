import { useCallback } from 'react'
import { Alert } from 'react-native'
import { useRouter } from 'expo-router'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { botGroupRouteHref } from '../bots/bot-group-room-host'
import { useOpenBotHome } from '../bots/chats/use-open-bot-home'
import type { HomeBotRow } from './bots/home-bot-rows'

/** Opens a Home bot row: its home chat (or a named pane), its group room, or a shared agent's page. */
export function useHomeOpenBot(): (row: HomeBotRow, paneKey?: string) => void {
  const router = useRouter()
  const t = useMobileTranslation()
  const openBotHome = useOpenBotHome({ standalone: true })
  return useCallback(
    (row: HomeBotRow, paneKey?: string) =>
      // A shared agent opens while its owner's computer is away: its page says so.
      row.kind === 'shared'
        ? router.push(
            `/h/${encodeURIComponent(row.pairedHostId)}/shared/${encodeURIComponent(row.environmentId)}`
          )
        : row.offline
          ? Alert.alert(
              t('bots.list.cantReach', 'Can’t reach {{host}}. Its bots show when it’s back.', {
                host: row.hostLabel
              })
            )
          : row.kind === 'bot'
            ? openBotHome(row, row.bot, paneKey ? { paneKey } : undefined)
            : router.push(botGroupRouteHref(row.pairedHostId, row.group.id, row.executionHost)),
    [openBotHome, router, t]
  )
}
