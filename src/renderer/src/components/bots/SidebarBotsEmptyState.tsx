import type { JSX } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { HideSidebarMenu } from '@/components/sidebar/chrome/sidebar-nav-controls'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { BotAvatarTile } from './BotAvatar'
import { BOT_MASCOT_URLS } from './bot-mascots'
import { appStoreActions } from '@/store/actions'
import { useSidebarBotsCardPitch } from './sidebar-bots-card-pitch'

// Three faces hint at a team of bots, the intro's fleet story in miniature.
const FACES = [BOT_MASCOT_URLS.A1, BOT_MASCOT_URLS.E1, BOT_MASCOT_URLS.M1]

/**
 * The Bots section before the first bot: a raised card to make one, or a quiet New bot row before then. Skip (or right-click › Hide) turns
 * bots off, the same switch as Settings › Bots › Enable bots, so turning that on brings the section back.
 * A web client has no Bots settings page to turn them back on, so it offers no Skip; the header folds it away.
 */
export function SidebarBotsEmptyState({ onNewBot }: { onNewBot: () => void }): JSX.Element {
  const t = useTranslate()
  const updateSettings = appStoreActions.updateSettings
  const canSkip = !isWebClientLocation()
  const skipBots = (): void => {
    void updateSettings({ botsEnabled: false })
  }

  const pitch = useSidebarBotsCardPitch()

  // Quiet until onboarding settles, or once the Bots feature tip already pitched them.
  const quiet = (
    <div className="px-2">
      <Button type="button" size="xs" variant="ghost-muted" onClick={onNewBot}>
        <Plus />
        {t('bots.section.newBot', 'New bot')}
      </Button>
    </div>
  )

  // Opaque fill (not alpha) so the faces' ring can match the card and leave no halo.
  const card = !pitch ? (
    quiet
  ) : (
    <div className="mx-2 rounded-[10px] bg-(--bots-onboarding-card) p-3 shadow-xs ring-1 ring-foreground/[0.08] ring-inset [--bots-onboarding-card:var(--background)] dark:shadow-none dark:ring-foreground/10 dark:[--bots-onboarding-card:color-mix(in_srgb,var(--foreground)_7%,var(--sidebar))]">
      {/* The title wraps beside the faces, and drops below them before it would split a word. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className="flex shrink-0 -space-x-1" aria-hidden="true">
          {FACES.map((src) => (
            <BotAvatarTile
              key={src}
              src={src}
              fallback=""
              className="size-5 rounded-[5px] ring-2 ring-(--bots-onboarding-card)"
            />
          ))}
        </span>
        <div className="max-w-full grow basis-16 text-[13px] leading-tight font-semibold break-words text-foreground">
          {t('bots.section.emptyCardTitle', 'Your AI teammate')}
        </div>
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <Button type="button" size="xs" onClick={onNewBot}>
          <Plus />
          {t('bots.section.newBot', 'New bot')}
        </Button>
        {canSkip ? (
          <Button type="button" size="xs" variant="ghost-muted" onClick={skipBots}>
            {t('bots.section.emptySkip', 'Skip')}
          </Button>
        ) : null}
      </div>
    </div>
  )
  if (!canSkip) {
    return card
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{card}</ContextMenuTrigger>
      <HideSidebarMenu onHide={skipBots} />
    </ContextMenu>
  )
}
