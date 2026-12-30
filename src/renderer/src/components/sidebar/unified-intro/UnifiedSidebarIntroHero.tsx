import { useEffect, useState } from 'react'
import { ChevronDown, FolderPlus, GitBranch, House, MessageSquare } from 'lucide-react'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

const START_MS = 600
const LETTER_MS = 55
const PLACE_MS = 1000
const LIST_MS = 4200

/** Steps through the letters, then the places, then the list the task lands in, then starts over. */
function useScene(
  letters: number,
  places: number,
  still: boolean
): { typed: number; place: number; listed: boolean } {
  const [step, setStep] = useState(0)
  const last = letters + places
  useEffect(() => {
    if (still) {
      return
    }
    const wait =
      step === 0 ? START_MS : step < letters ? LETTER_MS : step < last ? PLACE_MS : LIST_MS
    const timer = window.setTimeout(() => setStep(step < last ? step + 1 : 0), wait)
    return () => window.clearTimeout(timer)
  }, [step, letters, last, still])
  return still
    ? { typed: letters, place: 0, listed: true }
    : {
        typed: Math.min(step, letters),
        place: Math.min(Math.max(0, step - letters), places - 1),
        listed: step === last
      }
}

const SCENE_CLASS =
  'absolute inset-0 flex flex-col justify-center pl-[18px] transition duration-500 ease-out motion-reduce:transition-none'

/** A close-up of typing in the launcher, then of the task in Threads. Both run off the edge, so neither reads as a second card. */
export function UnifiedSidebarIntroHero(): React.JSX.Element {
  const t = useTranslate()
  const title = t('sidebar.unified.intro.task', 'Fix the checkout bug')
  const task = Array.from(title)
  const workspace = t('sidebar.unified.intro.workspace', 'checkout-fix')
  const places = [
    { icon: MessageSquare, name: t('startPage.noProject', 'No project') },
    { icon: FolderPlus, name: t('startPage.newWorkspace', 'New workspace') },
    { icon: House, name: t('startPage.mainCheckout', 'Main checkout') },
    { icon: GitBranch, name: workspace }
  ]
  const { typed, place, listed } = useScene(task.length, places.length, usePrefersReducedMotion())
  return (
    <div
      aria-hidden="true"
      className="relative h-40 overflow-hidden border-b border-(--notice-border) bg-[radial-gradient(120%_100%_at_0%_0%,color-mix(in_srgb,var(--unread)_24%,transparent),transparent_55%),radial-gradient(90%_90%_at_100%_100%,color-mix(in_srgb,var(--agent-question)_14%,transparent),transparent_60%)]"
    >
      <div className={cn(SCENE_CLASS, 'gap-3.5', listed && '-translate-y-6 opacity-0')}>
        <div className="-mr-6 flex h-16 items-center rounded-2xl border border-(--notice-border) bg-card pl-5 text-xl tracking-tight whitespace-pre text-foreground dark:bg-worktree-sidebar">
          {task.slice(0, typed).join('')}
          <span className="ml-0.5 h-6 w-0.5 rounded-full bg-unread" />
        </div>
        <div className="relative h-5 text-sm text-muted-foreground">
          {places.map(({ icon: Icon, name }, index) => (
            <span
              key={index}
              className={cn(
                'absolute inset-y-0 left-5 flex items-center gap-2 transition duration-300 ease-out motion-reduce:transition-none',
                index !== place && 'opacity-0',
                index < place && '-translate-y-3',
                index > place && 'translate-y-3'
              )}
            >
              <Icon className="size-4" strokeWidth={1.75} />
              {name}
              <ChevronDown className="size-3.5 opacity-60" />
            </span>
          ))}
        </div>
      </div>
      <div className={cn(SCENE_CLASS, 'justify-start', !listed && 'translate-y-6 opacity-0')}>
        <div className="mt-6 -mr-6 h-40 shrink-0 rounded-tl-2xl border border-(--notice-border) bg-card pt-3 pr-10 pl-4 dark:bg-worktree-sidebar">
          <div className="text-xs font-medium text-muted-foreground">
            {t('sidebar.unified.showThreads', 'Threads')}
          </div>
          <ThreadLine title={title} workspace={workspace}>
            <span className="size-3 rounded-full border-[1.5px] border-agent-working/25 border-t-agent-working motion-safe:animate-spin" />
          </ThreadLine>
          <ThreadLine
            title={t('sidebar.unified.intro.otherTask', 'Show the cart count')}
            workspace={t('sidebar.unified.intro.otherWorkspace', 'cart-badge')}
          >
            <span className="text-xs font-medium text-agent-question-text">
              {t('sidebar.cardSlot.needsYou', 'Needs you')}
            </span>
          </ThreadLine>
        </div>
      </div>
    </div>
  )
}

function ThreadLine({
  title,
  workspace,
  children
}: {
  title: string
  workspace: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="mt-2.5 flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="truncate text-sm font-medium text-foreground">{title}</div>
        <div className="truncate text-xs text-muted-foreground">{workspace}</div>
      </div>
      <span className="flex h-5 shrink-0 items-center">{children}</span>
    </div>
  )
}
