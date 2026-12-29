import { useEffect, useSyncExternalStore } from 'react'
import { InfoIcon, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useTranslate } from '@/i18n/use-translate'
import { useBots, useBotsEnabled, subscribeToBotCatalog } from '@/lib/bot-catalog'
import { isBotHostListingHydrated, readKnownNoBot } from '@/lib/bot-catalog-snapshot'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { openBotFollowUpsChangeDialog } from './bot-follow-ups-change-dialog-state'
import { resolveWorkspaceAgent } from '../../../../../shared/bots/work/workspace-agent-resolution'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

const knownEmpty = () => isBotHostListingHydrated() && readKnownNoBot()

const NOTICE_TOAST_ID = 'bot-follow-ups-change-notice'

function useBotPageShown(enabled: boolean): boolean {
  const bots = useBots(enabled)
  return useAppStoreFieldsWhen(
    enabled,
    [
      'activeView',
      'activeWorktreeId',
      'activeWorkspaceExecutionHostId',
      'activePendingCreationId',
      'pendingWorktreeCreations',
      'startPages'
    ],
    (state) => {
      const { activeWorktreeId, activeWorkspaceExecutionHostId } = state
      return (
        activeWorktreeId !== null &&
        selectWorkspaceShown(state, activeWorktreeId) &&
        resolveWorkspaceAgent(
          bots,
          activeWorktreeId,
          activeWorkspaceExecutionHostId ?? undefined
        ) !== null
      )
    },
    false
  )
}

function BotFollowUpsChangeToast({
  toastId,
  scoped
}: {
  toastId: string | number
  scoped: boolean
}): React.JSX.Element {
  const t = useTranslate()
  // Why: bots turned off (here or in another window) make the bot page a plain folder.
  const botsEnabled = useBotsEnabled()
  const botPageShown = useBotPageShown(scoped && botsEnabled)
  useEffect(() => {
    if (scoped && !botPageShown) {
      toast.dismiss(toastId)
    }
  }, [scoped, botPageShown, toastId])

  return (
    <Card size="notice" data-toast-card className="w-(--width)">
      <div className="flex items-start gap-2.5 px-4 py-3.5 text-popover-foreground">
        <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
          <p className="text-sm font-medium break-words">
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
        </div>
        {/* -mr-1.5 puts the glyph, not the hit box, 16px from the edge to match the left padding. */}
        <Button
          variant="ghost-muted"
          size="icon-xs"
          className="-mt-0.5 -mr-1.5"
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

export function showBotFollowUpsChangeNotice(mode: 'bot-page' | 'preview' = 'bot-page'): void {
  toast.custom(
    (toastId) => <BotFollowUpsChangeToast toastId={toastId} scoped={mode === 'bot-page'} />,
    {
      id: NOTICE_TOAST_ID,
      duration: Infinity,
      closeButton: false,
      unstyled: true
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
  const noBots = useSyncExternalStore(due ? subscribeToBotCatalog : subscribeToNothing, knownEmpty)
  const botPageShown = useBotPageShown(due)

  useEffect(() => {
    if (!due || (!noBots && !botPageShown)) {
      return
    }
    // A first bot created after the upgrade shouldn't trigger a change notice.
    appStoreActions.markBotFollowUpsChangeNoticeSeen()
    if (botPageShown) {
      showBotFollowUpsChangeNotice()
    }
  }, [due, noBots, botPageShown])
}
