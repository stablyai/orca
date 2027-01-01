import type { ReactNode } from 'react'
import { Server, type LucideIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { MiddleEllipsisLabel } from '@/components/new-workspace/run-target/MiddleEllipsisLabel'

export function NativeChatPromptPill({
  icon: Icon,
  avatar,
  label,
  spokenLabel,
  muted = false,
  draggable = true,
  selected,
  detail,
  host,
  trailing,
  ...badgeProps
}: {
  icon: LucideIcon
  /** Shown in place of the icon when there is a picture for what the pill names, as a bot's. */
  avatar?: ReactNode
  label: string
  /** What a screen reader says for the pill in place of what it shows, e.g. "Skill: Review". */
  spokenLabel?: ReactNode
  /** Dimmed and dashed: what it names can't be used now, as a deleted or paused bot. */
  muted?: boolean
  draggable?: boolean
  selected: boolean
  title?: string
  /** What the pill names inside its label's owner, after `›` (a bot's chat); only it is cut short. */
  detail?: ReactNode
  /** Remote host shown inline with a Server icon when a mentioned bot's name collides across hosts. */
  host?: string
  /** A control at the pill's end, such as a bot pill's ⌄. */
  trailing?: ReactNode
  className?: string
}): React.JSX.Element {
  // Hidden text, not aria-label: a plain span can't carry an accessible name.
  const hidden = spokenLabel ? true : undefined
  const labelClassName =
    detail !== undefined
      ? 'shrink-0'
      : host !== undefined
        ? 'min-w-[calc-size(max-content,min(size,8ch+1em))] shrink-[1000] truncate'
        : 'truncate'
  return (
    <Badge
      dir="ltr"
      variant="promptPill"
      draggable={draggable}
      data-selected={selected}
      data-muted={muted || undefined}
      {...badgeProps}
    >
      {spokenLabel ? <span className="sr-only">{spokenLabel}</span> : null}
      {avatar ? (
        // Out of flow in an icon-sized box, so the pill sits on the baseline an icon pill does
        // whether the avatar is a picture or text (an emoji or initial); it overhangs by 1px.
        <span aria-hidden="true" className="pointer-events-none relative mx-px size-3 shrink-0">
          <span className="absolute -inset-px flex">{avatar}</span>
        </span>
      ) : (
        <Icon aria-hidden="true" />
      )}
      <span aria-hidden={hidden} className={labelClassName}>
        {label}
      </span>
      {host === undefined ? null : (
        <span
          aria-hidden="true"
          data-slot="prompt-pill-host"
          className="inline-flex min-w-0 shrink items-center gap-1 font-normal"
        >
          <Server className="size-3 shrink-0" aria-hidden="true" />
          {/* Hidden ::before holds the full host width so w-fit pills never shrink-loop on ellipsis. */}
          <span
            data-host={host}
            className="inline-grid min-w-0 max-w-full grid-cols-[minmax(0,1fr)] before:invisible before:col-start-1 before:row-start-1 before:block before:h-0 before:min-w-0 before:overflow-hidden before:whitespace-pre before:content-[attr(data-host)]"
          >
            <span className="col-start-1 row-start-1 flex min-w-0">
              <MiddleEllipsisLabel text={host} />
            </span>
          </span>
        </span>
      )}
      {detail === undefined ? null : (
        <>
          <span aria-hidden className="shrink-0 opacity-70">
            ›
          </span>
          <span aria-hidden={hidden} className="min-w-0 truncate">
            {detail}
          </span>
        </>
      )}
      {trailing}
    </Badge>
  )
}
