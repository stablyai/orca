import type React from 'react'
import { useRef, useState } from 'react'
import { Bell } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  QuiboAttention,
  QuiboAttentionGroup,
  QuiboAttentionItem
} from './quibo-attention-items'
import { formatComputerName } from './QuiboTopBar'

export type QuiboNotificationBellProps = {
  attention: QuiboAttention
  activeOrgName: string | null
  showComputer: boolean
  /** The Needs you view is open. */
  active: boolean
  onOpenItem: (item: QuiboAttentionItem) => void
  onSeeAll: () => void
}

const GROUPS: readonly QuiboAttentionGroup[] = ['approvals', 'waiting', 'failed-ci']

function groupLabel(group: QuiboAttentionGroup, t: Translate): string {
  switch (group) {
    case 'approvals':
      return t('quibo.shell.bell.approvals', 'Approvals and questions')
    case 'waiting':
      return t('quibo.shell.bell.waiting', 'Waiting agents')
    case 'failed-ci':
      return t('quibo.shell.bell.failedCi', 'Failed CI')
  }
}

function itemDetail({ group, detail, prNumber }: QuiboAttentionItem, t: Translate): string {
  if (group === 'failed-ci') {
    return prNumber === null
      ? t('quibo.shell.bell.ciFailed', 'CI failed')
      : t('quibo.shell.bell.prCiFailed', 'PR #{{number}} · CI failed', { number: prNumber })
  }
  return (
    detail ||
    (group === 'waiting'
      ? t('quibo.shell.bell.agentWaits', 'Its agent is waiting')
      : t('quibo.shell.bell.needsOwner', 'Waiting for a person'))
  )
}

function notices({ unread, older, loading }: QuiboAttention, t: Translate): string[] {
  const names = (computers: readonly string[]): string =>
    computers.map(formatComputerName).join(', ')
  return [
    ...(unread.length > 0
      ? [
          t(
            'quibo.shell.bell.unread',
            'Could not read everything from {{computers}}. Items may be missing.',
            { computers: names(unread) }
          )
        ]
      : []),
    ...(older.length > 0
      ? [
          t(
            'quibo.shell.bell.older',
            '{{computers}} runs an older Quibo. Waiting agents or failed CI may be missing.',
            { computers: names(older) }
          )
        ]
      : []),
    ...(loading ? [t('quibo.shell.engine.checking', 'Checking…')] : [])
  ]
}

/** Everything that needs a person, from any screen. */
export function QuiboNotificationBell({
  attention,
  activeOrgName,
  showComputer,
  active,
  onOpenItem,
  onSeeAll
}: QuiboNotificationBellProps): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  // The opened screen takes the focus, so closing must not return it to the bell.
  const leavingRef = useRef(false)
  const { items, unread } = attention
  const count = items.length
  const missing = notices(attention, t)
  const label =
    count > 0
      ? t('quibo.shell.bell.labelCount', 'Notifications: {{value}}', { value: count })
      : unread.length > 0
        ? t('quibo.shell.bell.labelUnread', 'Notifications: could not be read')
        : t('quibo.shell.bell.label', 'Notifications')
  const leave = (go: () => void): void => {
    leavingRef.current = true
    setOpen(false)
    go()
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        leavingRef.current = false
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="quibo-bell"
          aria-label={label}
          aria-current={active ? 'page' : undefined}
          title={label}
          className="inline-flex h-[26px] min-w-[26px] items-center justify-center gap-1.5 rounded-md px-1.5 text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground"
        >
          <Bell className="size-3.5" />
          {count > 0 || unread.length > 0 ? (
            <span className="rounded-full border border-status-warning-border bg-status-warning-background px-1.5 text-2xs font-medium text-status-warning-text tabular-nums">
              {count > 0 ? count : '–'}
            </span>
          ) : null}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        aria-label={t('quibo.shell.bell.label', 'Notifications')}
        data-testid="quibo-bell-popover"
        className="flex w-[350px] max-w-[calc(100vw-1rem)] flex-col"
        onCloseAutoFocus={(event) => {
          if (leavingRef.current) {
            event.preventDefault()
          }
        }}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
          <span className="text-xs font-semibold">
            {t('quibo.shell.bell.title', 'Needs your attention')}
          </span>
          <button
            type="button"
            data-testid="quibo-bell-see-all"
            onClick={() => leave(onSeeAll)}
            className="rounded px-1 text-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t('quibo.shell.bell.seeAll', 'See all')}
          </button>
        </div>
        <div className="flex max-h-[min(28rem,70vh)] flex-col gap-3 overflow-y-auto p-2 scrollbar-sleek">
          {GROUPS.map((group) => {
            const members = items.filter((item) => item.group === group)
            return members.length > 0 ? (
              <section key={group} aria-label={groupLabel(group, t)} data-bell-group={group}>
                <h3 className="px-2 pb-1 text-2xs font-medium text-muted-foreground">
                  {groupLabel(group, t)} ({members.length})
                </h3>
                {members.map((item) => {
                  const origin = [
                    item.source && item.source.orgName !== activeOrgName
                      ? item.source.orgName
                      : null,
                    item.source && showComputer
                      ? formatComputerName(item.source.computerName)
                      : null
                  ].filter(Boolean)
                  return (
                    <button
                      key={item.key}
                      type="button"
                      data-testid="quibo-bell-item"
                      onClick={() => leave(() => onOpenItem(item))}
                      className="flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    >
                      <span className="flex w-full items-baseline gap-1.5 text-xs">
                        <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                          {item.cardId}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-medium">{item.title}</span>
                      </span>
                      <span className="flex w-full items-baseline gap-2 text-2xs text-muted-foreground">
                        <span
                          className={`min-w-0 flex-1 truncate ${group === 'failed-ci' ? 'text-destructive' : ''}`}
                        >
                          {itemDetail(item, t)}
                        </span>
                        {origin.length > 0 ? (
                          <span className="max-w-[45%] shrink-0 truncate">
                            {origin.join(' · ')}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  )
                })}
              </section>
            ) : null
          })}
          {missing.map((text) => (
            <p key={text} role="status" className="px-2 text-xs text-muted-foreground">
              {text}
            </p>
          ))}
          {count === 0 && missing.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-muted-foreground">
              {t('quibo.shell.needsYou.empty', 'Nothing needs you right now')}
            </p>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}
