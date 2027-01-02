import { FolderClosed, MessagesSquare } from 'lucide-react'
import { BotFaceIcon } from '@/components/icons/BotFaceIcon'
import { Badge } from '@/components/ui/badge'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useTranslate } from '@/i18n/use-translate'

// UTC on both sides, so every time zone reads the same calendar day.
const THREADS_ETA = Date.UTC(2026, 11, 31)
const ETA_FORMAT: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeZone: 'UTC' }

export function MobileViewsBanner(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="@container overflow-hidden rounded-xl border border-border bg-card bg-[radial-gradient(90%_140%_at_100%_0%,color-mix(in_srgb,var(--unread)_18%,transparent),transparent_60%),radial-gradient(60%_120%_at_70%_100%,color-mix(in_srgb,var(--agent-question)_10%,transparent),transparent_65%)] shadow-xs">
      <div className="flex items-stretch justify-between gap-6 px-5">
        <div className="min-w-0 self-center py-5">
          <h3 className="text-settings-heading font-semibold text-balance">
            {t('settings.mobile.viewsBanner.title', 'Threads are coming to mobile soon')}
          </h3>
          <p className="mt-1 text-settings-detail leading-relaxed text-pretty text-muted-foreground">
            {t(
              'settings.mobile.viewsBanner.body',
              'Workspaces and Bots work on mobile today. Threads arrives in the next app update.'
            )}
          </p>
          <Badge variant="dot" className="mt-3">
            <span className="size-1.5 rounded-full bg-unread" aria-hidden="true" />
            {t('settings.mobile.viewsBanner.eta', 'ETA {{date}}', {
              date: uiDateTimeFormat(ETA_FORMAT).format(THREADS_ETA)
            })}
          </Badge>
        </div>
        <PhoneArt />
      </div>
    </div>
  )
}

/** A phone running off the bottom edge: two views it has, and the outline of the one to come. */
function PhoneArt(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      aria-hidden="true"
      className="relative hidden min-h-35 w-44 shrink-0 self-stretch text-2xs font-medium select-none @md:block"
    >
      <div className="absolute inset-x-0 top-5 -bottom-6 rounded-t-3xl border border-b-0 border-border bg-background px-2.5 pt-2 shadow-xs">
        <div className="mx-auto mb-2 h-1 w-9 rounded-full bg-foreground/15" />
        <div className="space-y-1.5">
          <div className="flex h-6 items-center gap-1.5 rounded-md bg-secondary px-2 text-foreground">
            <FolderClosed className="size-3 shrink-0" />
            <span className="truncate">{t('sidebar.unified.showWorkspaces', 'Workspaces')}</span>
          </div>
          <div className="flex h-6 items-center gap-1.5 rounded-md bg-secondary px-2 text-foreground">
            <BotFaceIcon className="size-3 shrink-0" />
            <span className="truncate">{t('bots.section.title', 'Bots')}</span>
          </div>
          <div className="flex h-6 items-center gap-1.5 rounded-md border border-dashed border-unread/50 px-2 text-muted-foreground">
            <MessagesSquare className="size-3 shrink-0" />
            <span className="truncate">{t('threads.title', 'Threads')}</span>
          </div>
        </div>
      </div>
    </div>
  )
}
