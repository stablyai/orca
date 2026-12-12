import type React from 'react'
import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Collapse } from '@/components/ui/collapse'
import {
  SETTINGS_GROUP_NESTED_INSET_CLASS,
  SETTINGS_GROUP_ROW_BLEED_CLASS
} from '../section-layout/SettingsGroup'
import { useSettingsTargetReveal } from '../section-layout/settings-target-highlight'

export function SettingsSyncDisclosure({
  label,
  summary,
  nested = false,
  forceOpen = false,
  open: controlledOpen,
  onOpenChange,
  children
}: {
  label: string
  summary?: React.ReactNode
  nested?: boolean
  forceOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children: React.ReactNode
}): React.JSX.Element {
  const [ownOpen, setOwnOpen] = useState(false)
  const open = controlledOpen ?? ownOpen
  const setOpen = (next: boolean): void => {
    if (controlledOpen === undefined) {
      setOwnOpen(next)
    }
    onOpenChange?.(next)
  }
  const expanded = open || forceOpen
  const revealRef = useSettingsTargetReveal<HTMLDivElement>(() => setOpen(true))

  return (
    <div ref={revealRef} data-settings-group-disclosure="" className="border-t border-border">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setOpen(!open)}
        disabled={forceOpen}
        className={cn(
          'flex min-h-11 w-full items-start gap-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50',
          nested
            ? 'py-2.5 text-xs font-medium text-muted-foreground hover:text-foreground disabled:cursor-default disabled:hover:text-muted-foreground'
            : cn(
                SETTINGS_GROUP_ROW_BLEED_CLASS,
                'w-[calc(100%+2.5rem)] cursor-pointer py-3 text-sm font-medium text-foreground hover:bg-accent/40 disabled:cursor-default disabled:hover:bg-transparent'
              )
        )}
      >
        {forceOpen ? null : (
          <ChevronRight
            aria-hidden="true"
            className={cn(
              'mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 ease-out motion-reduce:transition-none',
              expanded && 'rotate-90'
            )}
          />
        )}
        <span className="min-w-0 flex-1">
          <span className="block leading-5">{label}</span>
          {summary ? (
            <span className="mt-0.5 block text-settings-detail font-normal text-muted-foreground">
              {summary}
            </span>
          ) : null}
        </span>
      </button>
      <Collapse open={expanded} keepMounted>
        <div className={nested ? 'pl-6' : SETTINGS_GROUP_NESTED_INSET_CLASS}>{children}</div>
      </Collapse>
    </div>
  )
}
