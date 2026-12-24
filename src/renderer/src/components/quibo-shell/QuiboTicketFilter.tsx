import type React from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { RailPageFilterButton } from '@/components/rail-page/RailPageToolbar'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  showsFinished,
  TICKET_HOLDERS,
  TICKET_STATES,
  withFinished,
  type HiddenTickets,
  type TicketHolder,
  type TicketKindCounts,
  type TicketState
} from './quibo-ticket-visibility'

const stateLabels = (t: Translate): Record<TicketState, string> => ({
  open: t('quibo.shell.ticketFilter.open', 'Open'),
  'in-progress': t('quibo.shell.ticketFilter.inProgress', 'In progress'),
  finished: t('quibo.shell.ticketFilter.finished', 'Finished')
})
const holderLabels = (t: Translate): Record<TicketHolder, string> => ({
  quibo: 'Quibo',
  herdr: 'herdr',
  outside: t('quibo.shell.external.outside', 'Outside'),
  finished: t('quibo.shell.ticketFilter.finishedElsewhere', 'Finished elsewhere')
})

const toggled = <T,>(all: readonly T[], value: T): T[] =>
  all.includes(value) ? all.filter((each) => each !== value) : [...all, value]

/** Chooses which tickets are listed, with finished ones one press away. */
export function QuiboTicketFilter({
  counts,
  hidden,
  onChange
}: {
  /** Of every ticket the filter could hide or show. */
  counts: TicketKindCounts
  hidden: HiddenTickets
  onChange: (hidden: HiddenTickets) => void
}): React.JSX.Element {
  const t = useTranslate()
  const states = stateLabels(t)
  const holders = holderLabels(t)
  const synced =
    hidden.holders.length > 0 ||
    TICKET_HOLDERS.some((holder) => holder !== 'quibo' && counts.holders[holder] > 0)
  // Finished tickets are hidden at first and have their own button, so they are not a filter in use.
  const active =
    hidden.holders.length + hidden.states.filter((state) => state !== 'finished').length
  const finishedShown = showsFinished(hidden)
  const option = (key: string, label: string, count: number, next: HiddenTickets, on: boolean) => (
    <DropdownMenuCheckboxItem
      key={key}
      checked={on}
      onCheckedChange={() => onChange(next)}
      onSelect={(event) => event.preventDefault()}
    >
      {label} <span className="text-muted-foreground tabular-nums">{count}</span>
    </DropdownMenuCheckboxItem>
  )

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <RailPageFilterButton activeCount={active} data-testid="quibo-ticket-filter" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-52">
          <DropdownMenuLabel>{t('quibo.shell.ticketFilter.status', 'Status')}</DropdownMenuLabel>
          {TICKET_STATES.map((state) =>
            option(
              state,
              states[state],
              counts.states[state],
              { ...hidden, states: toggled(hidden.states, state) },
              !hidden.states.includes(state)
            )
          )}
          {synced ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>
                {t('quibo.shell.ticketFilter.holder', 'Who has it')}
              </DropdownMenuLabel>
              {TICKET_HOLDERS.map((holder) =>
                option(
                  `holder-${holder}`,
                  holders[holder],
                  counts.holders[holder],
                  { ...hidden, holders: toggled(hidden.holders, holder) },
                  !hidden.holders.includes(holder)
                )
              )}
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {counts.states.finished > 0 ? (
        <Button
          type="button"
          variant="ghost"
          size="toolbar"
          data-testid="quibo-toggle-finished"
          onClick={() => onChange(withFinished(hidden, !finishedShown))}
        >
          {finishedShown ? (
            t('quibo.shell.ticketFilter.hideFinished', 'Hide finished')
          ) : (
            <>
              {t('quibo.shell.ticketFilter.showFinished', 'Show finished')}
              <span className="text-muted-foreground tabular-nums">{counts.states.finished}</span>
            </>
          )}
        </Button>
      ) : null}
    </>
  )
}
