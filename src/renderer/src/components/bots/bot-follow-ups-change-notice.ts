import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useBotsEnabled, subscribeToBotCatalog } from '@/lib/bot-catalog'
import { isBotHostListingHydrated, readBots, readKnownNoBot } from '@/lib/bot-catalog-snapshot'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { openBotFollowUpsChangeDialog } from './bot-follow-ups-change-dialog-state'

const idle = () => () => {}
const existingBots = () =>
  readBots().length > 0 ? true : isBotHostListingHydrated() && readKnownNoBot() ? false : null

const NOTICE_TOAST_ID = 'bot-follow-ups-change-notice'

export function showBotFollowUpsChangeNotice(): void {
  toast.info(translate('bots.followUpsChangeNotice.title', 'Bots now handle follow-ups faster'), {
    id: NOTICE_TOAST_ID,
    duration: Infinity,
    action: {
      label: translate('bots.followUpsChangeNotice.howItWorks', 'How it works'),
      onClick: openBotFollowUpsChangeDialog
    }
  })
}

/** Tells an owner who already has bots, once, that bots stopped queueing follow-ups. */
export function useBotFollowUpsChangeNotice(): void {
  // Why no hydration check: the seen flag defaults to true until the persisted value arrives.
  const seen = useAppStoreKey('botFollowUpsChangeNoticeSeen')
  // Why: an owner who already chose either way needs no announcement of the default.
  const unchosen = useAppStoreKey(
    'settings',
    (settings) => settings !== null && settings.botFollowUps === undefined
  )
  const enabled = useBotsEnabled()
  const due = !seen && unchosen && enabled && !isPairedWebClientWindow()
  const hasBot = useSyncExternalStore(due ? subscribeToBotCatalog : idle, existingBots)

  useEffect(() => {
    if (!due || hasBot === null) {
      return
    }
    // A first bot created after the upgrade shouldn't trigger a change notice.
    appStoreActions.markBotFollowUpsChangeNoticeSeen()
    if (hasBot) {
      showBotFollowUpsChangeNotice()
    }
  }, [due, hasBot])
}
