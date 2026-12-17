import { useRef, useState, type RefObject } from 'react'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { restoreFocusOnClose } from '@/lib/overlay-interaction/overlay-focus-ownership'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { canConnectSshStatus } from '@/ssh/ssh-connection-recoverability'
import { STATUS_LABELS, statusColor } from '../../settings/ssh/targets/SshTargetCard'
import { HostListOverflowNote } from '../../host-picker/HostListOverflowNote'
import { findSshHostMatches, type SshStatusMenuTarget } from './ssh-status-menu-rows'
import {
  moreSshHostMatchesLabel,
  noMatchingSshHostsLabel,
  searchSshHostsLabel
} from './ssh-status-segment-copy'
import { connectSshTargetFromStatusMenu } from './SshTargetStatusRow'
import { useTranslate } from '@/i18n/use-translate'

/** Searchable picker for the SSH hosts the Remote Hosts menu has no room to list. */
export function SshHostFindPopover({
  open,
  onOpenChange,
  targets,
  anchorRef
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  targets: readonly SshStatusMenuTarget[]
  anchorRef: RefObject<HTMLButtonElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const dismissedByPointerRef = useRef(false)
  // Why own filtering: cmdk would mount and score an item per host, the DOM cost this avoids.
  const { shown, hiddenCount } = open
    ? findSshHostMatches(targets, query)
    : { shown: [], hiddenCount: 0 }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setQuery('')
        }
        onOpenChange(next)
      }}
    >
      <PopoverAnchor virtualRef={anchorRef} />
      <PopoverContent
        side="top"
        align="start"
        className="w-[min(20rem,calc(100vw-1rem))]"
        onOpenAutoFocus={() => {
          dismissedByPointerRef.current = false
        }}
        onPointerDownOutside={() => {
          dismissedByPointerRef.current = true
        }}
        onCloseAutoFocus={(event) =>
          restoreFocusOnClose(event, () => {
            // Anchors have no automatic focus return; keyboard closes restore the status button while outside clicks keep focus.
            if (!dismissedByPointerRef.current) {
              anchorRef.current?.focus()
            }
          })
        }
      >
        <Command shouldFilter={false} label={searchSshHostsLabel(t)}>
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder={searchSshHostsLabel(t)}
          />
          <CommandList>
            <CommandEmpty>{noMatchingSshHostsLabel(t)}</CommandEmpty>
            {shown.map((target) => (
              <CommandItem
                key={target.id}
                value={target.id}
                selection="palette"
                disabled={!canConnectSshStatus(target.status)}
                onSelect={() => {
                  onOpenChange(false)
                  setQuery('')
                  void connectSshTargetFromStatusMenu(target.id)
                }}
              >
                <span
                  className={cn('size-1.5 shrink-0 rounded-full', statusColor(target.status))}
                />
                <span className="min-w-0 flex-1 truncate">{target.label}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {STATUS_LABELS[target.status]}
                </span>
              </CommandItem>
            ))}
          </CommandList>
          <HostListOverflowNote hiddenCount={hiddenCount} label={moreSshHostMatchesLabel} />
        </Command>
      </PopoverContent>
    </Popover>
  )
}
