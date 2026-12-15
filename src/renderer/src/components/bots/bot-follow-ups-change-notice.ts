import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useBotsEnabled, subscribeToBotCatalog } from '@/lib/bot-catalog'
import { readBots, readKnownNoBot } from '@/lib/bot-catalog-snapshot'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'

const idle = () => () => {}
const existingBots = () => (readBots().length > 0 ? true : readKnownNoBot() ? false : null)

function showBotFollowUpsChangeNotice(): void {
  toast.info(
    translate('bots.followUpsChangeNotice.title', 'Bots now take your follow-ups right away'),
    {
      id: 'bot-follow-ups-change-notice',
      description: translate(
        'bots.followUpsChangeNotice.description',
        'A message you send in Orca while a bot is working joins what it’s doing instead of waiting for it to finish. Slack is unchanged. You can change this in Settings › Bots.'
      ),
      duration: Infinity,
      action: {
        label: translate('bots.followUpsChangeNotice.keepQueueing', 'Keep queueing'),
        onClick: () => void appStoreActions.updateSettings({ botFollowUps: 'queue' })
      }
    }
  )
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
