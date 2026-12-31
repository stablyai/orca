import { useCallback, useLayoutEffect, useRef } from 'react'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useRouteHandoff } from '../navigation/route-handoff'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { BotGroupRoomPlace } from './bot-group-room-host'
import type { PhoneBot } from './core/host-bots-operations'
import { botHomeWorktreeId } from './core/host-bots-read'
import { openBotItemFile } from './items/bot-item-file-open'

type OpenBotFile = (botId: string, path: string) => void

/** One callback for the room's life: a bot list read, reconnect or hide redraws no turn's text. */
export function useMobileBotGroupFileOpener({
  bots,
  client,
  place,
  roomId,
  active,
  onError
}: {
  bots: readonly PhoneBot[]
  client: RpcClient
  place: BotGroupRoomPlace
  roomId: string
  active: boolean
  onError: (message: string) => void
}): OpenBotFile {
  const { pairedHostId: hostId, executionHost } = place
  const router = useRouteHandoff()
  const t = useMobileTranslation()
  const open = useRef<OpenBotFile | null>(null)
  const target = useRef<PhoneBot | null>(null)
  // A slow path lookup must not navigate after leaving a thread, even after returning to it.
  useLayoutEffect(() => {
    return () => {
      target.current = null
    }
  }, [client, hostId, executionHost, roomId, active])
  useLayoutEffect(() => {
    const source = target.current
    if (!source) {
      return
    }
    // A roster refresh can replace every bot even when only another member changed.
    const bot = bots.find((member) => member.id === source.id)
    if (
      !bot ||
      bot.folderWorkspaceId !== source.folderWorkspaceId ||
      bot.shareViewer?.accountId !== source.shareViewer?.accountId
    ) {
      target.current = null
    }
  }, [bots])
  useLayoutEffect(() => {
    open.current = (botId, path) => {
      const bot = active ? bots.find((member) => member.id === botId) : undefined
      if (!bot) {
        return
      }
      const generation = client.getGeneration?.()
      target.current = bot
      openBotItemFile({
        path,
        router,
        client,
        hostId,
        executionHost,
        worktreeId: botHomeWorktreeId(bot),
        shareViewer: bot.shareViewer,
        allowHostFiles: !bot.shareViewer,
        t,
        toast: onError,
        current: () => target.current === bot && client.getGeneration?.() === generation
      })
    }
  }, [bots, client, executionHost, active, hostId, router, t, onError])
  return useCallback((botId, path) => open.current?.(botId, path), [])
}
