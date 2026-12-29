import { useLayoutEffect, useState } from 'react'
import { ArrowRight, Sparkles, type LucideIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { NOTIFICATION_CARD_STACK_BOTTOM } from '@/lib/notifications/notification-card-stack-height'

const HEADING_ID = 'sidebar-sections-intro-heading'

export type SidebarSectionsIntroRow = {
  id: string
  icon: LucideIcon
  label: string
  badge?: string
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}

function Hero({ rows }: { rows: SidebarSectionsIntroRow[] }): React.JSX.Element {
  return (
    <div
      aria-hidden="true"
      className="relative h-[9.5rem] overflow-hidden border-b border-(--notice-border) bg-[radial-gradient(120%_100%_at_0%_0%,color-mix(in_srgb,var(--unread)_24%,transparent),transparent_55%),radial-gradient(90%_90%_at_100%_100%,color-mix(in_srgb,var(--agent-question)_14%,transparent),transparent_60%)]"
    >
      <div className="absolute top-5 left-6 flex h-[10.5rem] w-[13rem] flex-col gap-2.5 rounded-[10px] border border-(--notice-border) bg-worktree-sidebar px-2.5 py-2.5 text-foreground shadow-floating">
        {rows.map((row, index) => (
          <div key={row.id} className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5 text-2xs font-semibold">
              <row.icon size={11} strokeWidth={1.75} className="text-muted-foreground" />
              {row.label}
            </div>
            <span className="h-1.5 w-4/5 rounded-full bg-foreground/10" />
            {index === 0 ? <span className="h-1.5 w-3/5 rounded-full bg-foreground/10" /> : null}
          </div>
        ))}
      </div>
    </div>
  )
}

// The same buttons serve both stages; a double-click must not answer the next one.
const once = (run: () => void) => (event: React.MouseEvent) => {
  if (event.detail <= 1) {
    run()
  }
}

const MIN_CARD_WIDTH = 260
const EDGE_GAP = 12

/** While previewing, the card sits beside the sidebar so it never covers the sections it switches. */
function usePreviewLeft(active: boolean): number | undefined {
  const [left, setLeft] = useState<number>()
  useLayoutEffect(() => {
    const sidebar = active
      ? document.querySelector<HTMLElement>('[data-sidebar-content-shell]')
      : null
    if (!sidebar) {
      setLeft(undefined)
      return
    }
    // Constrain only the drawn width during preview, leaving the saved sidebar width intact.
    const previousMaxWidth = sidebar.style.maxWidth
    const measure = (): void => {
      const available = window.innerWidth - sidebar.getBoundingClientRect().left - 2 * EDGE_GAP
      sidebar.style.maxWidth = `${Math.max(220, available - MIN_CARD_WIDTH)}px`
      setLeft(sidebar.getBoundingClientRect().right + EDGE_GAP)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(sidebar)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      sidebar.style.maxWidth = previousMaxWidth
      window.removeEventListener('resize', measure)
    }
  }, [active])
  return left
}

/** One-time bottom-left announcement; Try it turns the same card into live section switches. */
export function SidebarSectionsIntroCard({
  stage,
  saving = false,
  rows,
  threadsOffered,
  onPreview,
  onDismiss,
  onKeep,
  onGoBack
}: {
  saving?: boolean
  stage: 'intro' | 'preview'
  rows: SidebarSectionsIntroRow[]
  threadsOffered?: boolean
  onPreview: () => void
  onDismiss: () => void
  onKeep: () => void
  onGoBack: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intro = stage === 'intro'
  const showThreads = threadsOffered ?? rows.some((row) => row.id === 'threads')
  const left = usePreviewLeft(!intro)
  const notNow = t('settings.sidebarSections.intro.notNow', 'Not now')
  return (
    <div
      data-paints-over-native-views=""
      style={{
        bottom: NOTIFICATION_CARD_STACK_BOTTOM,
        left,
        maxWidth: left === undefined ? undefined : `calc(100vw - ${left + EDGE_GAP}px)`
      }}
      className="fixed left-3 z-50 w-[22.25rem] max-w-[calc(100vw-1.5rem)] transition-[left] duration-200 motion-reduce:transition-none animate-in fade-in-0 motion-safe:slide-in-from-bottom-3"
      onKeyDown={(event) => {
        if (!saving && event.key === 'Escape') {
          event.stopPropagation()
          ;(intro ? onDismiss : onGoBack)()
        }
      }}
    >
      <Card
        size="notice"
        role="complementary"
        aria-labelledby={HEADING_ID}
        className="relative overflow-visible"
      >
        {intro ? (
          <>
            <NoticeCloseButton disabled={saving} label={notNow} onClick={onDismiss} />
            <div className="overflow-hidden rounded-t-xl">
              <Hero rows={rows} />
            </div>
          </>
        ) : null}
        <div className="px-[18px] pt-4 pb-4">
          {intro ? (
            <div className="mb-1.5 inline-flex items-center gap-1.5 text-2xs font-medium text-unread">
              <Sparkles className="size-3" aria-hidden="true" />
              {t('appRail.intro.eyebrow', 'New in Orca')}
            </div>
          ) : null}
          <h2 id={HEADING_ID} className="text-[16px] leading-snug font-semibold tracking-[-0.02em]">
            {intro
              ? t('settings.sidebarSections.intro.title', 'Make the sidebar yours')
              : t('settings.sidebarSections.intro.previewTitle', 'Choose your sections')}
          </h2>
          <p className="mt-1.5 text-[13px] leading-relaxed text-(--notice-description)">
            {intro
              ? showThreads
                ? t(
                    'settings.sidebarSections.intro.body',
                    'Show only the sections you use: Projects, Bots, or the new Threads view.'
                  )
                : t(
                    'settings.sidebarSections.intro.bodyWithoutThreads',
                    'Show only the sections you use: Projects or Bots.'
                  )
              : t(
                  'settings.sidebarSections.intro.previewBody',
                  'The sidebar updates as you switch. Go back to undo your changes.'
                )}
          </p>
          {intro ? null : (
            <div className="mt-3">
              {rows.map((row) => (
                <label
                  key={row.id}
                  htmlFor={`${HEADING_ID}-${row.id}`}
                  className="flex min-h-9 items-center gap-2.5 py-1 text-[13px]"
                >
                  <row.icon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="min-w-0 truncate">{row.label}</span>
                    {row.badge ? <Badge variant="warning">{row.badge}</Badge> : null}
                  </span>
                  <Switch
                    id={`${HEADING_ID}-${row.id}`}
                    className="ml-auto"
                    checked={row.checked}
                    disabled={saving || row.disabled}
                    onCheckedChange={row.onChange}
                  />
                </label>
              ))}
            </div>
          )}
          <div
            className="mt-4 flex flex-wrap items-center justify-end gap-2"
            // A held Enter must not answer the next stage too.
            onKeyDown={(event) => event.repeat && event.preventDefault()}
          >
            <Button
              disabled={saving}
              variant="ghost"
              size="sm-notice"
              onClick={once(intro ? onDismiss : onGoBack)}
            >
              {intro ? notNow : t('appRail.intro.goBack', 'Go back')}
            </Button>
            <Button disabled={saving} size="sm-notice" onClick={once(intro ? onPreview : onKeep)}>
              {intro ? (
                <>
                  {t('settings.sidebarSections.intro.preview', 'Try it')}
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </>
              ) : (
                t('appRail.intro.keep', 'Keep it')
              )}
            </Button>
          </div>
        </div>
      </Card>
    </div>
  )
}
