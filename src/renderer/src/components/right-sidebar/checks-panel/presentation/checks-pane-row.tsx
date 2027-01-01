import { useState } from 'react'
import { ChevronRight, CircleDashed, ExternalLink, RotateCw } from 'lucide-react'
import { getCheckStatusLabel } from '@/components/github/pr-check-presentation'
import { MiddleTruncatedName } from '@/components/sidebar/workspace-creation/base-ref-update/local-base-ref-not-updated-card'
import { Button } from '@/components/ui/button'
import { SpinnerFrame } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { cn } from '@/lib/class-names'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import { CHECK_COLOR, CHECK_ICON, checkPresentationKey } from './check-presentation'
import { useCheckRunDuration } from './check-run-time'

export const PANE_ROW = 'relative flex h-9 items-center gap-2 px-3 text-[13px] leading-5'
/** Covers its whole row, so the row is one real button with its actions beside it. */
export const PANE_ROW_BUTTON =
  'flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 text-left outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset'
const PANE_ROW_FILL = 'hover:bg-accent/60 has-[[aria-expanded=true]]:bg-accent/60'
const ICON_SIZE = 'size-4 @max-[240px]:size-3.5'
// Without hover the actions always show; with it, only on the hovered or keyboard-focused row.
const HIDDEN_ACTIONS = 'can-hover:[[data-check-row]:not(:hover,:has(:focus-visible))_&]:opacity-0'
const ACTIONS_WIDTH = ['[--row-actions:0px]', '[--row-actions:24px]', '[--row-actions:48px]']
const FADE_UNDER_ACTIONS =
  'mask-[linear-gradient(to_left,transparent_var(--row-actions),#000_calc(var(--row-actions)+20px))] can-hover:[[data-check-row]:not(:hover,:has(:focus-visible))_&]:mask-none'
const RERUNNABLE = new Set<PRCheckDetail['conclusion']>(['failure', 'timed_out', 'cancelled'])

export function PaneCheckIcon({ check }: { check: PRCheckDetail }): React.JSX.Element {
  const t = useTranslate()
  const key = checkPresentationKey(check)
  const Icon = CHECK_ICON[key] ?? CircleDashed
  const icon = (
    <Icon className={cn('block', ICON_SIZE, CHECK_COLOR[key] ?? 'text-muted-foreground')} />
  )
  return (
    <span role="img" aria-label={getCheckStatusLabel(check, t)} className="flex shrink-0">
      {key === 'pending' ? <SpinnerFrame>{icon}</SpinnerFrame> : icon}
    </span>
  )
}

export function PaneRowChevron({ open }: { open: boolean }): React.JSX.Element {
  return (
    <ChevronRight
      aria-hidden="true"
      className={cn(
        '-ml-1 size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none @max-[240px]:size-3',
        open && 'rotate-90'
      )}
    />
  )
}

/** Drops the workflow prefix when the line is short, then the middle, so "(shard 4 of 40)" stays. */
function CheckName({ name, longest }: { name: string; longest: number }): React.JSX.Element {
  const slash = name.indexOf(' / ')
  const cut = slash === -1 ? 0 : slash + 3
  const job = name.slice(cut)
  const suffix = / \([^()]+\)$/.exec(job)?.[0]
  return (
    // Wrapped lines stack upward from the bottom, so the job is the line in view and the prefix is clipped.
    <span className="flex h-5 min-w-0 flex-1 flex-wrap-reverse content-end overflow-hidden whitespace-pre">
      {cut > 0 ? <span className="shrink-0">{name.slice(0, cut)}</span> : null}
      {/* Every row wraps as the longest name would, so a list shows all of its prefixes or none. */}
      {/* That width is an estimate, so the name also grows into any room left on its line. */}
      <span className="flex max-w-full min-w-0 grow" style={{ flexBasis: `${longest - cut}ch` }}>
        <MiddleTruncatedName name={job} tailLength={suffix?.length} />
      </span>
    </span>
  )
}

function RowAction({
  label,
  busy = false,
  onClick,
  children
}: {
  label: string
  busy?: boolean
  onClick: (event: React.MouseEvent) => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted-inset"
          size="icon-xs"
          aria-label={label}
          aria-disabled={busy || undefined}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

export function ChecksPaneRow({
  check,
  providerName,
  longestName,
  expanded,
  onOpen,
  onRerun
}: {
  check: PRCheckDetail
  providerName: string
  /** Characters in the longest name of the list. */
  longestName: number
  /** Left out for a row that opens on the provider instead of in place. */
  expanded?: boolean
  onOpen?: (event: React.MouseEvent) => void
  onRerun?: (check: PRCheckDetail) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const { text: duration, details } = useCheckRunDuration(check)
  const [rerunning, setRerunning] = useState(false)
  const { url } = check
  const openLabel = t('pullRequestSidebar.openOnProvider', 'Open on {{provider}}', {
    provider: providerName
  })
  const canRerun = onRerun !== undefined && RERUNNABLE.has(check.conclusion)
  const showLink = url !== null && expanded !== undefined
  const rerun = (): void => {
    if (!onRerun || rerunning) {
      return
    }
    setRerunning(true)
    void onRerun(check).finally(() => setRerunning(false))
  }
  const body = (
    <>
      <PaneCheckIcon check={check} />
      <span className={cn('flex min-w-0 flex-1', FADE_UNDER_ACTIONS)}>
        <CheckName name={check.name} longest={longestName} />
      </span>
    </>
  )
  return (
    <div
      data-check-row=""
      className={cn(
        PANE_ROW,
        onOpen && PANE_ROW_FILL,
        ACTIONS_WIDTH[Number(canRerun) + Number(showLink)]
      )}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          {onOpen ? (
            <button
              type="button"
              className={PANE_ROW_BUTTON}
              aria-expanded={expanded}
              onClick={onOpen}
            >
              {body}
            </button>
          ) : (
            <div className="flex min-w-0 flex-1 items-center gap-2">{body}</div>
          )}
        </TooltipTrigger>
        <TooltipContent side="left" className="max-w-80 wrap-anywhere">
          <div>{[check.name, duration].filter(Boolean).join(' | ')}</div>
          {details.map((line) => (
            <div key={line}>{line}</div>
          ))}
        </TooltipContent>
      </Tooltip>
      {/* No width of its own: the actions lie over the name's end, so nothing in the row moves. */}
      <span className="relative z-10 -ml-2 w-0">
        <span
          className={cn(
            'absolute top-1/2 right-0 flex -translate-y-1/2 items-center',
            HIDDEN_ACTIONS
          )}
        >
          {canRerun ? (
            <RowAction
              label={t('auto.components.PullRequestPage.522d9353e1', 'Rerun')}
              busy={rerunning}
              onClick={rerun}
            >
              <RotateCw className={cn(rerunning && 'animate-spin motion-reduce:animate-none')} />
            </RowAction>
          ) : null}
          {showLink ? (
            <RowAction label={openLabel} onClick={(event) => openAppHttpLink(url, { event })}>
              <ExternalLink />
            </RowAction>
          ) : null}
        </span>
      </span>
      {duration ? (
        <span className="hidden min-w-[7ch] shrink-0 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums @min-[380px]:block">
          {duration}
        </span>
      ) : null}
      {expanded !== undefined ? (
        <PaneRowChevron open={expanded} />
      ) : url ? (
        <ExternalLink
          aria-hidden="true"
          className="-ml-1 size-3.5 shrink-0 text-muted-foreground @max-[240px]:size-3"
        />
      ) : null}
    </div>
  )
}
