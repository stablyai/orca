import type { BotItem } from '../../../../src/shared/bots/bot-items'
import { createItemSessionLookup } from './item-session-lookup'
import { liveItemPaneKey } from '../../session/tabs/notification-pane-tab'
import { useState, useLayoutEffect } from 'react'
import { locateItemSession } from './bot-item-operations'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

export type ItemNavigation = {
  onOpenWorker: (worker: BotChatTreeWorker) => void
  onBack: () => void
  onOpenFile: (path: string) => void
  onOpenChat: (item: BotItem, id?: string) => void
}

export function useItemSession(
  client: RpcClient | null,
  itemKey: string,
  navigation: ItemNavigation,
  showToast: (message: string) => void,
  shared: boolean
) {
  const t = useMobileTranslation()
  const [lookup] = useState(createItemSessionLookup)
  useLayoutEffect(() => lookup.cancel, [client, itemKey, shared, lookup])
  const onOpenSession = async (address: string) => {
    if (shared || !client) {
      return
    }
    const generation = client.getGeneration?.()
    const pane = await lookup.confirm(
      () => locateItemSession(client, address),
      () => generation === client.getGeneration?.()
    )
    if (pane === undefined) {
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
    navigation.onOpenWorker({
      ...pane,
      paneKey: liveItemPaneKey(pane.paneKey, pane.terminalHandle),
      key: address,
      title: t('bots.items.link.session', 'Open session'),
      state: 'running',
      startedAt: 0
    })
  }
  function supersede<Args extends unknown[]>(open: (...args: Args) => void) {
    return (...args: Args) => {
      lookup.cancel()
      open(...args)
    }
  }
  return {
    onNavigate: lookup.cancel,
    onOpenSession: shared ? undefined : onOpenSession,
    onBack: supersede(navigation.onBack),
    onOpenFile: supersede(navigation.onOpenFile),
    onOpenChat: supersede(navigation.onOpenChat),
    onOpenWorker: supersede(navigation.onOpenWorker)
  }
}
