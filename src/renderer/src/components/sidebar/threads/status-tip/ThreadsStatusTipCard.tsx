import { ChevronDown, ChevronRight, Lightbulb } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { IntroCardFrame } from '@/components/ui/IntroCardFrame'
import { useTranslate } from '@/i18n/use-translate'
import { agentStateLabel } from '@/lib/agent-status/presentation/agent-state-label'
import { cn } from '@/lib/class-names'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'

const HEADING_ID = 'threads-status-tip-heading'

function Lane({
  label,
  count,
  folded = false
}: {
  label: string
  count: number
  folded?: boolean
}): React.JSX.Element {
  const Chevron = folded ? ChevronRight : ChevronDown
  return (
    <div className="flex h-7 items-center gap-1.5 text-xs font-semibold text-foreground">
      <span className="truncate">{label}</span>
      <Chevron className="size-3 shrink-0 text-muted-foreground" />
      <span className="ml-auto text-2xs font-normal text-muted-foreground tabular-nums">
        {count}
      </span>
    </div>
  )
}

function Line({ title, dot }: { title: string; dot: string }): React.JSX.Element {
  return (
    <div className="mb-1 flex h-6 items-center gap-2 pl-2 text-xs text-foreground">
      <span className="truncate">{title}</span>
      <span className={cn('ml-auto size-2 shrink-0 rounded-full', dot)} />
    </div>
  )
}

/** The list as the tip would arrange it; it runs off the edge, so it does not read as a second card. */
function Hero(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      aria-hidden="true"
      className="relative h-43 overflow-hidden rounded-t-xl border-b border-(--notice-border) bg-[radial-gradient(120%_100%_at_0%_0%,color-mix(in_srgb,var(--unread)_24%,transparent),transparent_55%),radial-gradient(90%_90%_at_100%_100%,color-mix(in_srgb,var(--agent-question)_14%,transparent),transparent_60%)] bg-clip-padding"
    >
      <div className="absolute inset-x-10 top-5 h-52 rounded-2xl border border-(--notice-border) bg-card px-4 py-2 dark:bg-worktree-sidebar">
        <Lane label={agentStateLabel('working', t)} count={3} folded />
        <Lane label={t('sidebar.cardSlot.needsYou', 'Needs you')} count={1} />
        <Line
          title={t('sidebar.unified.intro.otherTask', 'Show the cart count')}
          dot="bg-agent-question"
        />
        <Lane label={agentStateLabel('done', t)} count={2} />
        <Line title={t('sidebar.unified.intro.task', 'Fix the checkout bug')} dot="bg-agent-done" />
      </div>
    </div>
  )
}

export function ThreadsStatusTipCard({
  onAccept,
  onDismiss
}: {
  onAccept: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const notNow = t('settings.sidebarSections.intro.notNow', 'Not now')
  return (
    <IntroCardFrame headingId={HEADING_ID} closeLabel={notNow} onClose={onDismiss}>
      <Hero />
      <div className="px-[18px] pt-4 pb-4">
        <div className="mb-1.5 inline-flex items-center gap-1.5 text-2xs font-medium text-unread">
          <Lightbulb className="size-3" aria-hidden="true" />
          {t('featureTips.eyebrowTip', 'Tip')}
        </div>
        <h2 id={HEADING_ID} className="text-base leading-snug font-semibold">
          {t('sidebar.unified.statusTip.title', 'Group threads by status')}
        </h2>
        <p className="mt-1.5 text-[13px] leading-relaxed text-(--notice-description)">
          {t(
            'sidebar.unified.statusTip.body',
            'See at a glance what needs you and what’s done. Change it anytime in Thread options.'
          )}
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <Button {...keepPaneFocusPressProps} variant="ghost" size="sm-notice" onClick={onDismiss}>
            {notNow}
          </Button>
          <Button {...keepPaneFocusPressProps} size="sm-notice" onClick={onAccept}>
            {t('sidebar.unified.statusTip.accept', 'Group by status')}
          </Button>
        </div>
      </div>
    </IntroCardFrame>
  )
}
