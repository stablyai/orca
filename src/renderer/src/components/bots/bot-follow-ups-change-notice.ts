import { useEffect } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useBotsEnabled, useHasBot } from '@/lib/bot-catalog'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'

function showBotFollowUpsChangeNotice(): void {
  // Why mark before showing: seen means shown, so a quit or reload never repeats it.
  useAppStore.getState().markBotFollowUpsChangeNoticeSeen()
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
        onClick: () => void useAppStore.getState().updateSettings({ botFollowUps: 'queue' })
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
  const due = !seen && unchosen
  const enabled = useBotsEnabled()
  const hasBot = useHasBot(due && enabled)

  useEffect(() => {
    // Why: a paired web client's bots follow the host's setting, not this window's.
    if (due && hasBot === true && !isPairedWebClientWindow()) {
      showBotFollowUpsChangeNotice()
    }
  }, [due, hasBot])
}
