import { createContext, Fragment, useContext } from 'react'
import { CircleAlert, CircleX, MoreHorizontal, Pause } from 'lucide-react'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

/** The title of the row whose actions render inside it; null outside a row. */
export const BotRowTitle = createContext<string | null>(null)

/** What a row's leading icon says in place of its kind; null shows the kind. */
export type BotRowState =
  | { kind: 'failed'; label: string; reason?: string | null }
  /** Won't run, needs sign-in, stopped at a usage limit. */
  | { kind: 'alert'; label: string; reason?: string | null }
  | { kind: 'running'; label: string }
  | { kind: 'paused'; label: string }
  /** Being deleted; never trouble, never dimmed. */
  | { kind: 'deleting'; label: string }

/** Failed and alert rows stay listed under a folded section. */
export const isBotRowTrouble = (state: BotRowState | null): boolean =>
  state?.kind === 'failed' || state?.kind === 'alert'

const GLYPH = 'size-3.5 shrink-0'

/** The state's glyph, the only color on a calm row; `kind` shows while it has none. */
export function BotRowStateIcon({
  state,
  kind
}: {
  state: BotRowState | null
  kind?: React.ReactNode
}): React.JSX.Element | null {
  if (!state) {
    return kind ? <>{kind}</> : null
  }
  switch (state.kind) {
    case 'failed':
      return <CircleX aria-hidden className={cn(GLYPH, 'text-destructive')} />
    case 'alert':
      return <CircleAlert aria-hidden className={cn(GLYPH, 'text-agent-question')} />
    case 'running':
      return <AgentWorkingSpinner size={12} />
    case 'paused':
      return <Pause aria-hidden className={cn(GLYPH, 'text-muted-foreground')} />
    case 'deleting':
      return (
        <span aria-hidden className="flex">
          <AgentWorkingSpinner size={12} />
        </span>
      )
  }
}

/** An action's accessible name with its row's title ("Pause: Morning digest"): hidden actions stay in the
 *  accessibility tree, so a list of rows' Pause buttons must read apart. */
function useRowActionLabel(label: string): string {
  const t = useTranslate()
  const title = useContext(BotRowTitle)
  return title
    ? t('bots.needs.actionFor', '{{action}}: {{title}}', { action: label, title })
    : label
}

/** An icon-only row action, named by its tooltip. */
export function BotRowIconButton({
  label,
  disabled,
  onClick,
  children
}: {
  label: string
  disabled?: boolean
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const name = useRowActionLabel(label)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={name}
          disabled={disabled}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export type BotRowMenuItem = {
  icon: React.ReactNode
  label: string
  onSelect: () => void
  disabled?: boolean
  variant?: 'destructive'
}

/** A row's ⋯ menu: its commands, then a separator before where it opens. */
export function BotRowMoreMenu({
  groups
}: {
  groups: readonly (readonly BotRowMenuItem[])[]
}): React.JSX.Element {
  const t = useTranslate()
  const name = useRowActionLabel(t('bots.items.row.more', 'More'))
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={name}>
          <MoreHorizontal className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {groups
          .filter((group) => group.length > 0)
          .map((group, index) => (
            <Fragment key={group[0].label}>
              {index > 0 ? <DropdownMenuSeparator /> : null}
              {group.map((item) => (
                <DropdownMenuItem
                  key={item.label}
                  variant={item.variant}
                  disabled={item.disabled}
                  onSelect={item.onSelect}
                >
                  {item.icon}
                  {item.label}
                </DropdownMenuItem>
              ))}
            </Fragment>
          ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
