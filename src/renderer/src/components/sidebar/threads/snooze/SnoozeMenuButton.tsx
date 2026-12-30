import { useEffect, useRef, useState } from 'react'
import { AlarmClock, Clock } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { ROW_CONTROL_CLASS_NAME, rowControlGuards } from '../unified/RowHoverControls'
import { useCustomSnoozeRequest } from './custom-snooze-request'
import { SnoozeMenuItems } from './SnoozeMenuItems'

const firstMenuItem = (container: HTMLElement | null): HTMLElement | null =>
  container?.querySelector<HTMLElement>('[role="menuitem"]:not([data-disabled])') ?? null

export function SnoozeMenuButton({
  open,
  onOpenChange,
  paneKey,
  title,
  onSnooze,
  woke
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The thread's. */
  paneKey: string
  title: string
  onSnooze: (until: number) => void
  /** The row says Woke, so the button turns into that alarm. */
  woke: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('threads.snooze.action', 'Snooze thread')
  const [intent, setIntent] = useState<'pointer' | 'focus' | null>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  // Reopening during the close animation reuses the mounted content node, skipping onOpenAutoFocus.
  useEffect(() => {
    if (open) {
      firstMenuItem(contentRef.current)?.focus({ preventScroll: true })
    }
  }, [open])
  const props = {
    type: 'button' as const,
    'data-activity-thread-control': '',
    'aria-label': label,
    'aria-haspopup': 'menu' as const,
    className: cn(ROW_CONTROL_CLASS_NAME, (open || woke) && 'text-foreground'),
    ...rowControlGuards
  }
  const icon = woke ? <AlarmClock className="size-3.5" /> : <Clock className="size-3.5" />
  // Keep the menu and tooltip providers off the virtualized row mount path.
  if (!intent && !open) {
    return (
      <button
        {...props}
        aria-expanded={false}
        onPointerEnter={() => setIntent('pointer')}
        onFocus={() => setIntent('focus')}
        onPointerDown={(event) => {
          event.stopPropagation()
          if (event.button === 0 && !event.ctrlKey) {
            event.preventDefault()
            setIntent('pointer')
            onOpenChange(true)
          }
        }}
        onClick={(event) => {
          event.stopPropagation()
          setIntent('pointer')
          onOpenChange(true)
        }}
      >
        {icon}
      </button>
    )
  }
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button {...props} autoFocus={intent === 'focus'}>
              {icon}
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent variant="surface" side="right" sideOffset={8} showArrow={false}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        ref={contentRef}
        side="right"
        align="start"
        density="comfortable"
        // Beside the row and level with its top, so the two read as one.
        sideOffset={44}
        alignOffset={-8}
        className="min-w-40"
        // The menu's portal still bubbles React clicks to the row.
        onClick={(event) => event.stopPropagation()}
        onOpenAutoFocus={(event) => {
          const first = firstMenuItem(
            event.currentTarget instanceof HTMLElement ? event.currentTarget : contentRef.current
          )
          if (first) {
            event.preventDefault()
            first.focus({ preventScroll: true })
          }
        }}
        onCloseAutoFocus={(event) => {
          if (useCustomSnoozeRequest.getState().request) {
            event.preventDefault()
          }
        }}
      >
        <DropdownMenuLabel variant="create">{t('threads.snooze.menu', 'Snooze')}</DropdownMenuLabel>
        <SnoozeMenuItems
          Item={DropdownMenuItem}
          Separator={DropdownMenuSeparator}
          Shortcut={DropdownMenuShortcut}
          paneKey={paneKey}
          title={title}
          onSnooze={onSnooze}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
