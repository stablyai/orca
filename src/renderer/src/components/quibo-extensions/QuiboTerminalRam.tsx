import { cn } from '@/lib/class-names'

export type TerminalRamProps = {
  terminalMemoryLabel?: string | null
  ramOverWarning?: boolean
}

export function terminalRamIconTone(
  { ramOverWarning }: TerminalRamProps,
  commitToneClass: string | null
): string | null {
  return ramOverWarning ? 'text-status-warning-text' : commitToneClass
}

/** Memory used by all terminals, beside the status bar's terminal count. */
export function TerminalRamLabel({
  terminalMemoryLabel,
  ramOverWarning
}: TerminalRamProps): React.JSX.Element | null {
  return terminalMemoryLabel ? (
    <span
      className={cn(
        'text-[11px] tabular-nums',
        ramOverWarning ? 'text-status-warning-text' : 'text-muted-foreground'
      )}
    >
      {terminalMemoryLabel}
    </span>
  ) : null
}
