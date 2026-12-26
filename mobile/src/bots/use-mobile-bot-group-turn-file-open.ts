import { useCallback, useLayoutEffect, useRef } from 'react'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useRouteHandoff } from '../navigation/route-handoff'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { BotGroupRoomPlace } from './bot-group-room-host'
import { botHomeWorktreeId } from './core/host-bots-read'
import type { PhoneBot } from './core/host-bots-operations'
import { openBotItemFile } from './items/bot-item-file-open'

/** Opens a file a group reply links from its own bot's folder. The callback never changes, so a bot
 *  list read or a reconnect redraws no turn's text. */
export function useMobileBotGroupTurnFileOpen({
  client,
  place,
  roomId,
  bots,
  visible,
  onError
}: {
  client: RpcClient
  place: BotGroupRoomPlace
  roomId: string
  bots: readonly PhoneBot[]
  visible: boolean
  onError: (message: string) => void
}): (botId: string, path: string) => void {
  const { pairedHostId: hostId, executionHost } = place
  const router = useRouteHandoff()
  const t = useMobileTranslation()
  const shown = useRef<{ roomId: string; open: (botId: string, path: string) => void } | null>(null)
  useLayoutEffect(() => {
    if (!visible) {
      return
    }
    shown.current = {
      roomId,
      open: (botId, path) => {
        const bot = bots.find((bot) => bot.id === botId)
        if (!bot) {
          return
        }
        openBotItemFile({
          path,
          router,
          client,
          hostId,
          executionHost,
          worktreeId: botHomeWorktreeId(bot),
          shareViewer: bot.shareViewer,
          allowHostFiles: true,
          t,
          toast: onError,
          current: () => shown.current?.roomId === roomId
        })
      }
    }
    return () => {
      shown.current = null
    }
  }, [client, hostId, executionHost, roomId, bots, visible, onError, router, t])
  return useCallback((botId, path) => shown.current?.open(botId, path), [])
}
