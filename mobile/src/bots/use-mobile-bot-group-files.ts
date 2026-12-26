import { useLayoutEffect, useMemo, useRef } from 'react'
import type { MobileFilePreviewRouter } from '../files/preview/mobile-file-preview-navigation'
import type { Translate } from '../i18n/mobile-i18n'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { BotGroupRoomPlace } from './bot-group-room-host'
import type { PhoneBot } from './core/host-bots-operations'
import { botHomeWorktreeId } from './core/host-bots-read'
import { openBotItemFile } from './items/bot-item-file-open'

export type BotGroupFiles = { folderId: string; openFile?: (path: string) => void }

export function useMobileBotGroupFiles({
  bots,
  client,
  place,
  roomId,
  active,
  router,
  t,
  onError
}: {
  bots: readonly PhoneBot[]
  client: RpcClient
  place: BotGroupRoomPlace
  roomId: string
  active: boolean
  router: MobileFilePreviewRouter
  t: Translate
  onError: (message: string) => void
}) {
  const { pairedHostId: hostId, executionHost } = place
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
  return useMemo(() => {
    const files = new Map<string, BotGroupFiles>()
    for (const bot of bots) {
      const openFile = (path: string) => {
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
          current: () => target.current === bot
        })
      }
      files.set(bot.id, {
        folderId: bot.folderWorkspaceId,
        openFile: active ? openFile : undefined
      })
    }
    return files
  }, [bots, client, executionHost, active, hostId, router, t, onError])
}
