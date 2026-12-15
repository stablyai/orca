import { useAccountFilter } from './account-filter'
import { useLayoutEffect, useRef } from 'react'
import { Loader2 } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { SortableAccountRows, type SavedAccountReorder } from './sortable-account-rows'

export function AccountRowActionButton({
  icon,
  label,
  onClick,
  disabled = false,
  pending = false,
  destructive = false,
  className
}: {
  icon: React.ReactNode
  label: string
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
  disabled?: boolean
  pending?: boolean
  destructive?: boolean
  className?: string
}): React.JSX.Element {
  const isDisabled = disabled || pending
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* aria-disabled keeps the button focusable/hoverable for tooltip access while guarding activation. */}
        <Button
          variant={destructive ? 'ghost-muted-destructive' : 'ghost-muted'}
          size="icon-xs"
          onClick={(event) => {
            if (isDisabled) {
              event.preventDefault()
              event.stopPropagation()
              return
            }
            onClick(event)
          }}
          aria-disabled={isDisabled || undefined}
          aria-label={label}
          className={cn('size-[26px] aria-disabled:cursor-default', className)}
        >
          {pending ? <Loader2 className="size-3.5 animate-spin" /> : icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

const CAPPED_ACCOUNT_COUNT = 6

export function SavedAccountList<T extends { id: string }>({
  accounts,
  getSearchText,
  renderAccount,
  emptyState,
  resetKey,
  t = translate,
  className,
  reorder
}: {
  accounts: readonly T[]
  getSearchText: (account: T) => string
  renderAccount: (account: T, orderHandle?: React.ReactNode) => React.ReactNode
  emptyState?: React.ReactNode
  resetKey?: string
  t?: Translate
  className?: string
  reorder?: SavedAccountReorder<T>
}): React.JSX.Element | null {
  const { query, match } = useAccountFilter()
  const list = useRef<HTMLDivElement>(null)
  const capped = accounts.length > CAPPED_ACCOUNT_COUNT
  useLayoutEffect(() => {
    const current = capped && list.current?.querySelector<HTMLElement>('[data-current]')
    if (current && list.current) {
      list.current.scrollTop = current.offsetTop - list.current.clientHeight / 2
    }
  }, [capped, resetKey])
  if (accounts.length === 0) {
    return !query && emptyState ? <>{emptyState}</> : null
  }
  return (
    <div
      ref={list}
      className={cn(
        '@container',
        // Long rosters scroll in place; the gutters keep the active dot and row fill unclipped.
        capped &&
          'scrollbar-sleek relative -mr-2 -ml-2 max-h-[296px] overflow-y-auto pr-2 pl-2 @min-[440px]/providers:-ml-8 @min-[440px]/providers:pl-8',
        className
      )}
      key={resetKey}
    >
      {reorder && accounts.length > 1 && !query ? (
        <SortableAccountRows
          accounts={accounts}
          renderAccount={renderAccount}
          reorder={reorder}
          t={t}
        />
      ) : (
        accounts
          .filter((account) => !query || match(getSearchText(account)))
          .map((account) => renderAccount(account))
      )}
    </div>
  )
}
