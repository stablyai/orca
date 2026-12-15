import { useEffect, useSyncExternalStore } from 'react'
import { InfoIcon, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useTranslate } from '@/i18n/use-translate'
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

function BotFollowUpsChangeToast({ toastId }: { toastId: string | number }): React.JSX.Element {
  const t = useTranslate()
  return (
    <Card size="notice" data-toast-card className="w-(--width)">
      <div className="flex items-center gap-2.5 px-4 py-3.5 text-popover-foreground">
        <InfoIcon className="size-4 shrink-0" aria-hidden="true" />
        <p className="min-w-0 flex-1 truncate text-sm font-medium">
          {t('bots.followUpsChangeNotice.title', 'New: bots read follow-ups sooner')}
        </p>
        <Button
          size="sm"
          onClick={() => {
            toast.dismiss(toastId)
            openBotFollowUpsChangeDialog()
          }}
        >
          {t('bots.followUpsChangeNotice.details', 'Details')}
        </Button>
        {/* -mr-1.5 puts the glyph, not the hit box, 16px from the edge to match the left padding. */}
        <Button
          variant="ghost-muted"
          size="icon-xs"
          className="-mr-1.5"
          data-close-button
          aria-label={t('common.close', 'Close')}
          onClick={() => toast.dismiss(toastId)}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
    </Card>
  )
}

export function showBotFollowUpsChangeNotice(): void {
  toast.custom((toastId) => <BotFollowUpsChangeToast toastId={toastId} />, {
    id: NOTICE_TOAST_ID,
    duration: Infinity,
    closeButton: false,
    unstyled: true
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
