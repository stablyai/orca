import { useRef, useEffect } from 'react'
import { locateItemSession } from './bot-item-operations'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
export function useItemSession(
  client: RpcClient | null,
  itemKey: string,
  onOpenWorker: (worker: BotChatTreeWorker) => void,
  showToast: (message: string) => void,
  shared: boolean
) {
  const t = useMobileTranslation()
  const request = useRef(0)
  useEffect(
    () => () => {
      request.current++
    },
    [client, itemKey]
  )
  const onOpenSession = async (address: string) => {
    const attempt = ++request.current
    const generation = client?.getGeneration?.()
    const pane = client && (await locateItemSession(client, address))
    if (attempt !== request.current || generation !== client?.getGeneration?.()) {
      return
    }
    if (!pane) {
      showToast(
        t(
          'bots.items.link.sessionUnavailable',
          'No single open session found on this computer. It may be closed or asleep.'
        )
      )
      return
    }
    onOpenWorker({
      ...pane,
      key: address,
      title: t('bots.items.link.session', 'Open session'),
      state: 'running',
      startedAt: 0
    })
  }
  return shared ? {} : { onOpenSession }
}
