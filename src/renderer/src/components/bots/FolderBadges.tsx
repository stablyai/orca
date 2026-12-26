import type { ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { FilledBellIcon } from '@/components/sidebar/workspace-card/identity/worktree-card-glyphs'
import { cn } from '@/lib/class-names'
import type { FolderReview } from './folders/bot-folder-attention'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'

export function FolderSize({ members }: { members: readonly Entry[] }) {
  const count = members.length
  const t = useTranslate()
  return (
    <span className="truncate">
      {members.some((entry) => entry.kind === 'group')
        ? t('bots.folders.items', '{{count}} items', { count, defaultValue_one: '{{count}} item' })
        : t('bots.folders.size', '{{count}} bots', { count, defaultValue_one: '{{count}} bot' })}
    </span>
  )
}

/** Counts above nine read as `9+`; the aria-label and title still carry the real number. */
function clampCount(count: number): string {
  return count > 9 ? '9+' : String(count)
}

const FOLDER_BADGE_CLASS =
  'ml-1.5 inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50'

/** One badge: the app's glyph for a state, its count, and what a click does. */
type FolderBadge = {
  key: string
  count: number
  label: string
  tone: string
  glyph: ReactNode
  pressed?: boolean
  onClick: () => void
}

/** A folder's second line: its size, then four badges — needs you (opens the review), working
 *  bots (the global running filter), working sessions (this folder's running filter), and unread
 *  finished sessions (opens the first, then the next on each click). Dot and spinner both count
 *  from the agent-status projection: bots with a working session (one per bot), and working
 *  sessions (one per pane key). */
export function FolderBadges({
  needsYou,
  waiting,
  runningBots,
  runningSessions,
  doneUnread,
  globalPressed,
  folderPressed,
  onReview,
  onToggleGlobal,
  onToggleFolder,
  onJumpDone
}: {
  needsYou: number
  waiting: () => FolderReview
  runningBots: number
  runningSessions: number
  doneUnread: number
  globalPressed: boolean
  folderPressed: boolean
  onReview: (review: FolderReview) => void
  onToggleGlobal: () => void
  onToggleFolder: () => void
  onJumpDone: () => void
}) {
  const t = useTranslate()
  const badges: FolderBadge[] = []
  if (needsYou > 0) {
    badges.push({
      key: 'needs',
      count: needsYou,
      label:
        needsYou === 1
          ? t('bots.folders.one', '1 needs you')
          : t('bots.folders.many', '{{count}} need you', { count: needsYou }),
      tone: 'text-agent-question-text tabular-nums',
      glyph: <AgentQuestionIcon className="size-3 shrink-0" />,
      onClick: () => onReview(waiting())
    })
  }
  // S-EXIT-2: a filter badge renders when its count is > 0 OR it is pressed (a pressed badge with
  // a zero count still shows `0`, so it stays clickable to leave the filter; S-BADGE-DOT1/RING1).
  if (runningBots > 0 || globalPressed) {
    badges.push({
      key: 'running-bots',
      count: runningBots,
      label: t('bots.folders.running', '{{count}} bots running', {
        count: runningBots,
        defaultValue_one: '1 bot running'
      }),
      tone: 'text-agent-working-text tabular-nums',
      glyph: (
        <span
          className={cn(
            'size-1.5 shrink-0 rounded-full bg-agent-working',
            !globalPressed && 'animate-pulse'
          )}
        />
      ),
      pressed: globalPressed,
      onClick: onToggleGlobal
    })
  }
  if (runningSessions > 0 || folderPressed) {
    badges.push({
      key: 'running-sessions',
      count: runningSessions,
      label: t('bots.folders.sessions', '{{count}} running sessions', {
        count: runningSessions,
        defaultValue_one: '1 running session'
      }),
      tone: 'text-agent-working-text tabular-nums',
      glyph: <AgentWorkingSpinner size={8} />,
      pressed: folderPressed,
      onClick: onToggleFolder
    })
  }
  if (doneUnread > 0) {
    badges.push({
      key: 'done-unread',
      count: doneUnread,
      label: t('bots.folders.doneUnread', '{{count}} unread finished', {
        count: doneUnread,
        defaultValue_one: '1 unread finished'
      }),
      tone: 'text-unread-bell tabular-nums',
      glyph: <FilledBellIcon className="size-3 shrink-0 text-unread-bell" />,
      onClick: onJumpDone
    })
  }
  return (
    <>
      {badges.map(({ key, count, label, tone, glyph, pressed, onClick }) => (
        <button
          key={key}
          type="button"
          title={label}
          aria-label={label}
          aria-pressed={pressed}
          data-bot-badge={key}
          className={cn(FOLDER_BADGE_CLASS, pressed && 'ring-2 ring-ring/60')}
          onClick={(event) => {
            event.stopPropagation()
            onClick()
          }}
        >
          {glyph}
          <span className={cn('font-medium', tone)}>{clampCount(count)}</span>
        </button>
      ))}
    </>
  )
}
