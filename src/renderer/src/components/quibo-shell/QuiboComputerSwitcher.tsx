import type React from 'react'
import { useRef, useState } from 'react'
import { Check, ChevronUp } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { QuiboComputerAgentsText } from './QuiboComputerAgentsText'
import type { QuiboComputerAgents } from './quibo-computer-agents'
import { computerConnectionLabel, computerDotClass } from './quibo-computer-connection'
import { STATUS_BAR_BUTTON, STATUS_BAR_PLAIN_TEXT } from './quibo-resource-reading'
import type { QuiboComputerOption, QuiboMachineOverview } from './quibo-shell-types'
import { formatComputerName } from './QuiboTopBar'

export type QuiboComputerSwitcherProps = {
  computers: readonly QuiboComputerOption[]
  activeComputer: QuiboComputerOption
  fleet: readonly QuiboMachineOverview[]
  orgName: string | null
  agents: ReadonlyMap<string, QuiboComputerAgents>
  onSelectComputer: (id: string) => void
  onOpenRemoteHosts: () => void
}

function ComputerRow({
  computer,
  entry,
  orgName,
  agents,
  selected,
  onSelect
}: {
  computer: QuiboComputerOption
  /** Null for All Machines, which is no single computer. */
  entry: QuiboMachineOverview | null
  orgName: string | null
  agents: QuiboComputerAgents | undefined
  selected: boolean
  onSelect: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const host = entry?.health ? formatComputerName(entry.health.hostname) : null
  return (
    <button
      type="button"
      data-testid={`quibo-computer-option-${computer.id}`}
      aria-current={selected ? 'true' : undefined}
      onClick={onSelect}
      className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <span
        className={`mt-1 size-2 shrink-0 rounded-full ${computerDotClass(computer.connection)}`}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2 text-xs">
          <span className="truncate font-medium">{computer.label}</span>
          {host && host !== formatComputerName(computer.label) ? (
            <span className="truncate text-2xs text-muted-foreground">{host}</span>
          ) : null}
        </span>
        <span className="block text-2xs text-muted-foreground first-letter:uppercase">
          {entry && computer.isLocal
            ? computerConnectionLabel(computer.connection, t)
            : computer.subtitle}
        </span>
        {entry && computer.connection === 'connected' && orgName ? (
          <span className="text-2xs text-muted-foreground">
            <QuiboComputerAgentsText agents={agents} orgName={orgName} />
          </span>
        ) : null}
      </span>
      {selected ? <Check className="mt-0.5 size-3.5 shrink-0" /> : null}
    </button>
  )
}

/** The selected computer's name, and the list to choose another one from. */
export function QuiboComputerSwitcher({
  computers,
  activeComputer,
  fleet,
  orgName,
  agents,
  onSelectComputer,
  onOpenRemoteHosts
}: QuiboComputerSwitcherProps): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)
  const selected = fleet.find(({ computer }) => computer.id === activeComputer.id)
  const name = activeComputer.isAllMachines
    ? activeComputer.label
    : formatComputerName(selected?.health?.hostname || activeComputer.label)
  const where =
    activeComputer.isAllMachines || activeComputer.isLocal || !activeComputer.address
      ? activeComputer.subtitle
      : activeComputer.address
  const moveFocus = (event: React.KeyboardEvent): void => {
    const rows = [...(contentRef.current?.querySelectorAll<HTMLElement>('button') ?? [])]
    const at = rows.findIndex((row) => row.contains(document.activeElement))
    const to = {
      ArrowDown: Math.min(at + 1, rows.length - 1),
      ArrowUp: Math.max(at - 1, 0),
      Home: 0,
      End: rows.length - 1
    }[event.key]
    if (to !== undefined) {
      event.preventDefault()
      rows[to]?.focus()
    }
  }
  const title = t('quibo.shell.switcher.title', 'Switch computer')
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="quibo-computer-switcher"
          title={title}
          className={`${STATUS_BAR_BUTTON} ${STATUS_BAR_PLAIN_TEXT}`}
        >
          <span
            className={`size-1.5 shrink-0 rounded-full ${computerDotClass(activeComputer.connection)}`}
          />
          <span className="max-w-72 truncate">
            {name} · {where}
          </span>
          <ChevronUp className="size-3 shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        ref={contentRef}
        side="top"
        align="start"
        sideOffset={6}
        aria-label={title}
        data-testid="quibo-computer-popover"
        onKeyDown={moveFocus}
        onOpenAutoFocus={(event) => {
          const current = contentRef.current?.querySelector<HTMLElement>('[aria-current="true"]')
          if (current) {
            event.preventDefault()
            current.focus()
          }
        }}
        className="flex w-[320px] max-w-[calc(100vw-1rem)] flex-col"
      >
        <div className="shrink-0 border-b border-border px-3 py-2 text-xs font-semibold">
          {title}
        </div>
        <div className="flex max-h-[min(28rem,70vh)] flex-col gap-0.5 overflow-y-auto p-1.5 scrollbar-sleek">
          {computers.map((computer) => (
            <ComputerRow
              key={computer.id}
              computer={computer}
              entry={fleet.find((entry) => entry.computer.id === computer.id) ?? null}
              orgName={orgName}
              agents={agents.get(computer.id)}
              selected={computer.id === activeComputer.id}
              onSelect={() => {
                setOpen(false)
                onSelectComputer(computer.id)
              }}
            />
          ))}
        </div>
        <div className="shrink-0 border-t border-border p-1.5">
          <button
            type="button"
            data-testid="quibo-switcher-remote-hosts"
            onClick={() => {
              setOpen(false)
              onOpenRemoteHosts()
            }}
            className="w-full rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t('quibo.shell.resources.remoteHosts', 'Remote hosts settings…')}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
