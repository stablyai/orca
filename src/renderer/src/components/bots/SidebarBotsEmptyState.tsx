import type { JSX } from 'react'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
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
  const canSkip = !isWebClientLocation()
  const setBotsEnabled = async (botsEnabled: boolean): Promise<void> => {
    try {
      await appStoreActions.updateSettingsOrThrow({ botsEnabled })
    } catch {
      toast.error(t('bots.section.settingsFailed', 'Couldn’t update bot settings.'))
      return
    }
    if (!botsEnabled) {
      toast(t('bots.section.turnedOff', 'Bots turned off'), {
        description: t('bots.section.turnOnAgain', 'Turn them back on in Settings → Bots.'),
        action: {
          label: t('common.undo', 'Undo'),
          onClick: () => void setBotsEnabled(true)
        }
      })
    }
  }
  const skipBots = (): void => void setBotsEnabled(false)

  const pitch = useSidebarBotsCardPitch()

  const quiet = (
    <div className="px-2">
      <Button
        type="button"
        size="xs"
        variant="ghost-muted-inset"
        className="w-full justify-start"
        onClick={onNewBot}
      >
        <Plus />
        {t('bots.section.newBot', 'New bot')}
      </Button>
    </div>
  )

  const card = !pitch ? (
    quiet
  ) : (
    <div className="@container mx-2 rounded-xl border border-worktree-sidebar-border bg-card p-2.5 text-card-foreground shadow-xs dark:bg-worktree-sidebar-accent dark:shadow-none">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 text-[13px] leading-5 font-semibold text-balance break-words">
          {t('bots.section.emptyCardTitle', 'Your AI teammate')}
        </span>
        <span className="flex shrink-0 -space-x-1 @max-[11rem]:hidden" aria-hidden="true">
          {FACES.map((src) => (
            <BotAvatarTile
              key={src}
              src={src}
              fallback=""
              className="size-5 rounded-md ring-2 ring-card dark:ring-worktree-sidebar-accent"
            />
          ))}
        </span>
      </div>
      <p className="mt-1 text-xs leading-4 text-pretty text-muted-foreground">
        {t('bots.section.emptyCardDetail', 'Assign tasks or schedule work.')}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-1">
        <Button
          type="button"
          size="xs"
          className="h-auto min-h-6 max-w-full grow whitespace-normal @min-[18rem]:grow-0"
          onClick={onNewBot}
        >
          <Plus />
          {t('bots.section.newBot', 'New bot')}
        </Button>
        {canSkip ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="xs-compact"
                variant="ghost-muted"
                className="h-auto min-h-6 max-w-full whitespace-normal @max-[10rem]:grow"
                onClick={skipBots}
              >
                {t('bots.section.emptySkip', 'Skip')}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {t('bots.section.skipHint', 'Turn off bots on this computer')}
            </TooltipContent>
          </Tooltip>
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
