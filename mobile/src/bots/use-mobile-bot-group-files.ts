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
  const scope = useRef(0)
  // A slow path lookup must not navigate after leaving a thread, even after returning to it.
  useLayoutEffect(() => {
    return () => {
      scope.current++
    }
  }, [client, hostId, executionHost, roomId, active, bots])
  return useMemo(() => {
    const files = new Map<string, BotGroupFiles>()
    for (const bot of bots) {
      const openFile = (path: string) => {
        const source = scope.current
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
          current: () => scope.current === source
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
