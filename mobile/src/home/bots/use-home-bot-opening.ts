import { useCallback, useRef, useState } from 'react'
import { Alert } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'
import { openListedBotGroup } from '../../bots/listed-bot-group'
import { holdsStoredBotHomeChat } from '../../bots/chats/stored-bot-home-chat'
import { useOpenBotHome } from '../../bots/chats/use-open-bot-home'
import {
  botLinkPublishGeneration,
  subscribeToPendingBotLink
} from '../../bots/links/pending-bot-link'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { useRouteHandoff } from '../../navigation/route-handoff'
import { useAppScreenFocus, useAppScreenFocused } from '../../navigation/use-app-screen-focus'
import { openInFeedMessage } from './home-bots-notice'
import type { HomeBotRow } from './home-bot-rows'

function useHomeFocus(cancelBot: () => void, onShow: () => void): boolean {
  useAppScreenFocus(
    useCallback(() => {
      onShow()
      let generation = botLinkPublishGeneration()
      const unsubscribe = subscribeToPendingBotLink(() => {
        const latest = botLinkPublishGeneration()
        if (latest !== generation) {
          generation = latest
          cancelBot()
        }
      })
      return () => {
        unsubscribe()
        cancelBot()
      }
    }, [cancelBot, onShow])
  )
  return useAppScreenFocused()
}

/** Opens a bot, room or shared agent from Home. `openingBot`: its computer is still starting the chat to
 *  open, which leaving Home, another choice or `cancelBot` drops. */
export function useHomeBotOpening(
  router: Pick<ReturnType<typeof useRouteHandoff>, 'push'>,
  onDemandHosts: ReadonlyMap<string, string>
) {
  const t = useMobileTranslation()
  const openBotHome = useOpenBotHome({ standalone: true })
  const queryClient = useQueryClient()
  // An older tap cannot open a chat after leaving Home or making another choice.
  const botTap = useRef(0)
  // The tap whose bot covers Home, which its computer may still move to a newer Home Chat.
  const coveringTap = useRef(0)
  const uncover = useCallback(() => {
    coveringTap.current = 0
  }, [])
  const [openingBot, setOpeningBot] = useState(false)
  const cancelBot = useCallback(() => {
    botTap.current += 1
    setOpeningBot(false)
  }, [])
  const focused = useHomeFocus(cancelBot, uncover)
  const openBot = useCallback(
    async (row: HomeBotRow, paneKey?: string) => {
      const tap = ++botTap.current
      uncover()
      setOpeningBot(false)
      if (row.kind === 'shared') {
        // A shared agent opens while its owner's computer is away: its page says so.
        router.push(
          `/h/${encodeURIComponent(row.pairedHostId)}/shared/${encodeURIComponent(row.environmentId)}?name=${encodeURIComponent(row.title)}`
        )
        return
      }
      if (row.offline) {
        const stored = row.kind === 'bot' && (await holdsStoredBotHomeChat(row, row.bot))
        if (tap !== botTap.current) {
          return
        }
        if (!stored) {
          const host = onDemandHosts.get(row.pairedHostId)
          Alert.alert(
            host === undefined
              ? t('bots.list.cantReach', 'Can’t reach {{host}}. Its bots show when it’s back.', {
                  host: row.hostLabel
                })
              : openInFeedMessage(t, host)
          )
          return
        }
      }
      if (row.kind === 'bot') {
        coveringTap.current = tap
        openBotHome(row, row.bot, {
          ...(row.offline ? { offline: true } : { paneKey }),
          onWaiting: setOpeningBot,
          current: () => tap === botTap.current,
          corrects: () => tap === coveringTap.current
        })
      } else {
        openListedBotGroup(queryClient, router, row)
      }
    },
    [onDemandHosts, openBotHome, queryClient, router, t, uncover]
  )
  return { openBot, openingBot, cancelBot, focused }
}
