import { Laptop, Server } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useCutLine } from '../accounts/account-facts-line'
import { ServerRowTag } from '../host-rows/ServerListRow'
import type { SessionSearchComputerRowText } from '../../session-search/session-search-status'

const NO_DETAILS: readonly string[] = []

type SessionHistoryComputerRowProps = SessionSearchComputerRowText & {
  kind: 'local' | 'server'
  name: string
  tag?: string | undefined
  dimmed?: boolean
  checked: boolean
  disabled?: boolean
  saveFailed: boolean
  onToggle: () => void
  action?: { label: string; onClick: () => void } | null
}

export function SessionHistoryComputerRow({
  kind,
  name,
  tag,
  status,
  passing = false,
  details = NO_DETAILS,
  dimmed = false,
  checked,
  disabled = false,
  saveFailed,
  onToggle,
  action = null
}: SessionHistoryComputerRowProps): React.JSX.Element {
  const t = useTranslate()
  const Icon = kind === 'local' ? Laptop : Server
  const [nameCut, measureName] = useCutLine()
  const hoverLines = nameCut ? [name, ...details] : details
  return (
    <div data-settings-row="" className="flex min-h-11 items-center gap-3 py-2">
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <div
        className={cn(
          'flex min-w-0 flex-1 items-center justify-between gap-x-3 gap-y-0.5',
          (!passing || saveFailed) && 'flex-wrap'
        )}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <div
              tabIndex={hoverLines.length > 0 ? 0 : undefined}
              aria-description={details.join(' ') || undefined}
              className={cn(
                'flex max-w-full items-center gap-2 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                passing ? 'min-w-[min(8ch,100%)]' : 'min-w-0'
              )}
            >
              <span
                ref={measureName}
                className={cn(
                  'min-w-0 truncate text-sm font-medium',
                  dimmed && 'text-muted-foreground'
                )}
              >
                {name}
              </span>
              {tag ? <ServerRowTag>{tag}</ServerRowTag> : null}
            </div>
          </TooltipTrigger>
          {hoverLines.length > 0 ? (
            // A cut name leaves no room beside it.
            <TooltipContent
              side={nameCut ? 'top' : 'right'}
              sideOffset={nameCut ? 4 : 8}
              className="max-w-[min(24rem,calc(100vw-1rem))] break-words whitespace-pre-line"
            >
              {hoverLines.join('\n')}
            </TooltipContent>
          ) : null}
        </Tooltip>
        {status || saveFailed ? (
          <p
            className={cn(
              'text-xs text-muted-foreground',
              passing && !saveFailed && 'min-w-0 shrink-[999] truncate'
            )}
          >
            {saveFailed
              ? `${t('sessionHistory.settings.saveError', 'Could not save. Try again.')} `
              : null}
            {status ? <span role="status">{status}</span> : null}
            {action ? (
              <Button
                type="button"
                variant="link"
                size="inlineText"
                className="ml-1"
                onClick={action.onClick}
              >
                {action.label}
              </Button>
            ) : null}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0">
        <Switch
          checked={checked}
          disabled={disabled}
          onCheckedChange={onToggle}
          aria-label={t('sessionHistory.settings.rowSwitchLabel', 'Search sessions on {{host}}', {
            host: name
          })}
        />
      </div>
    </div>
  )
}
