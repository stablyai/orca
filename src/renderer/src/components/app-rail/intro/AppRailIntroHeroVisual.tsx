import { Bell, BookOpen, CalendarClock, Layers, List } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import './app-rail-intro.css'

function MiniRailIcon({
  icon: Icon,
  active = false,
  dot = false
}: {
  icon: typeof Layers
  active?: boolean
  dot?: boolean
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'relative grid size-[22px] place-items-center rounded-[5px] text-muted-foreground',
        active && 'bg-worktree-sidebar-foreground/10 text-foreground'
      )}
    >
      <Icon size={12} strokeWidth={1.75} />
      {dot ? (
        <span className="orca-app-rail-intro-dot absolute top-[3px] right-[3px] size-1.5 rounded-full bg-unread ring-2 ring-worktree-sidebar" />
      ) : null}
    </span>
  )
}

function MiniRow({
  tone,
  title,
  detail
}: {
  tone: 'question' | 'unread'
  title: string
  detail: string
}): React.JSX.Element {
  return (
    <div className="orca-app-rail-intro-row flex items-start gap-[7px] rounded-[7px] bg-foreground/5 px-[7px] py-1.5">
      <span
        className={cn(
          'mt-1 size-1.5 shrink-0 rounded-full',
          tone === 'question' ? 'bg-agent-question' : 'bg-unread'
        )}
      />
      <span className="min-w-0">
        <span className="block text-[10.5px] font-medium leading-tight">{title}</span>
        <span className="block truncate text-[10px] text-muted-foreground">{detail}</span>
      </span>
    </div>
  )
}

/** A miniature rail with its Activity inbox filling in: decoration only, so hidden from assistive tech. */
export function AppRailIntroHeroVisual(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      aria-hidden="true"
      className="relative h-[11rem] overflow-hidden border-b border-(--notice-border) bg-[radial-gradient(120%_100%_at_0%_0%,color-mix(in_srgb,var(--unread)_24%,transparent),transparent_55%),radial-gradient(90%_90%_at_100%_100%,color-mix(in_srgb,var(--agent-question)_14%,transparent),transparent_60%)]"
    >
      <div className="absolute top-6 left-6 flex h-[10.5rem] w-[18.75rem] overflow-hidden rounded-[10px] border border-(--notice-border) bg-worktree-sidebar text-foreground shadow-floating">
        <div className="orca-app-rail-intro-rail flex w-[2.125rem] shrink-0 flex-col items-center gap-[9px] border-r border-worktree-sidebar-border pt-3">
          <MiniRailIcon icon={Layers} />
          <MiniRailIcon icon={Bell} active dot />
          <MiniRailIcon icon={List} />
          <MiniRailIcon icon={CalendarClock} />
          <MiniRailIcon icon={BookOpen} />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-[5px] px-2 py-2.5">
          <div className="flex justify-between px-1 pb-0.5 text-[11px] font-semibold">
            {t('appRail.intro.heroActivity', 'Activity')}
            <span className="text-[10px] font-medium text-muted-foreground">
              {t('appRail.intro.heroNeedYou', '2 need you')}
            </span>
          </div>
          <MiniRow
            tone="question"
            title={t('appRail.intro.heroRow1Title', 'Claude needs you')}
            detail={t('appRail.intro.heroRow1Detail', 'Approve the migration plan?')}
          />
          <MiniRow
            tone="question"
            title={t('appRail.intro.heroRow2Title', 'Release bot')}
            detail={t('appRail.intro.heroRow2Detail', 'Pick a reviewer for the PR')}
          />
          <MiniRow
            tone="unread"
            title={t('appRail.intro.heroRow3Title', 'Codex finished')}
            detail={t('appRail.intro.heroRow3Detail', 'All 42 tests pass')}
          />
        </div>
      </div>
    </div>
  )
}
