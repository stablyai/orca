import type React from 'react'
import { useId } from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { SettingsGroupNestedRows } from '../section-layout/SettingsGroup'

type AboutDisclosureRowProps = {
  icon?: React.ReactNode
  label: React.ReactNode
  labelClassName?: string
  /** One muted status line under the label; `@max-xs/about-row:` variants can shorten it when narrow. */
  summary?: React.ReactNode
  open: boolean
  onOpenChange: (open: boolean) => void
  toggleRef?: React.Ref<HTMLButtonElement>
  /** The row's one trailing control; it stays outside the toggle so it never folds the row. */
  control?: React.ReactNode
  children: React.ReactNode
}

/** A card row whose label folds sub-rows open in place, with its own control on the right. */
export function AboutDisclosureRow({
  icon,
  label,
  labelClassName,
  summary,
  open,
  onOpenChange,
  toggleRef,
  control,
  children
}: AboutDisclosureRowProps): React.JSX.Element {
  const summaryId = useId()
  const hasIcon = Boolean(icon)
  return (
    <>
      <div data-settings-row="" className="@container/about-row">
        <div
          className={cn(
            'grid items-center',
            hasIcon
              ? 'grid-cols-[auto_minmax(0,1fr)_auto] gap-x-2.5 py-1 @max-xs/about-row:gap-x-2'
              : 'grid-cols-[minmax(0,1fr)_auto] gap-x-3'
          )}
        >
          {icon ? <div className="col-start-1 row-start-1 row-end-3 shrink-0">{icon}</div> : null}
          <button
            ref={toggleRef}
            type="button"
            aria-expanded={open}
            aria-describedby={summary ? summaryId : undefined}
            onClick={() => onOpenChange(!open)}
            className={cn(
              'row-start-1 -mx-1 -my-0.5 flex max-w-full min-w-0 items-center gap-1.5 justify-self-start rounded-sm px-1 py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset',
              hasIcon ? 'col-start-2' : 'col-start-1'
            )}
          >
            <span className={cn('min-w-0 truncate text-sm font-medium', labelClassName)}>
              {label}
            </span>
            <ChevronRight
              aria-hidden
              className={cn(
                'size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
                open && 'rotate-90'
              )}
            />
          </button>
          {summary ? (
            <span
              id={summaryId}
              className={cn(
                'row-start-2 min-w-0 truncate text-settings-detail text-muted-foreground',
                hasIcon
                  ? 'col-start-2 @max-xs/about-row:col-end-4'
                  : 'col-start-1 @max-xs/about-row:col-end-3'
              )}
            >
              {summary}
            </span>
          ) : null}
          {control ? (
            <div
              className={cn(
                'row-start-1',
                hasIcon ? 'col-start-3' : 'col-start-2',
                summary && 'row-end-3 @max-xs/about-row:row-end-2'
              )}
            >
              {control}
            </div>
          ) : null}
        </div>
      </div>
      {open ? (
        <SettingsGroupNestedRows
          className={hasIcon ? 'pl-[2.875rem] @max-xs/about-servers:pl-0' : undefined}
        >
          {children}
        </SettingsGroupNestedRows>
      ) : null}
    </>
  )
}
