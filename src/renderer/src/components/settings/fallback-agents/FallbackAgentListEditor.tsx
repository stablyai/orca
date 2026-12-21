// An ordered, editable fallback-agent list: add, remove, and move up or down, all by keyboard too.
import { useEffect, useRef } from 'react'
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { botAgentLabel } from '@/components/bots/bot-presentation'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import {
  FALLBACK_AGENTS_MAX,
  type FallbackAgentId
} from '../../../../../shared/settings/shared-fallback-agents'
import {
  addFallbackAgent,
  addableFallbackAgents,
  moveFallbackAgent,
  removeFallbackAgent
} from './fallback-agent-list-edit'

type Focus = { agent: FallbackAgentId; control: 'up' | 'down' | 'remove' } | 'add' | null

export function FallbackAgentListEditor({
  value,
  onChange,
  disabled = false,
  skippedAgent,
  label
}: {
  value: readonly FallbackAgentId[]
  onChange: (next: FallbackAgentId[]) => void
  disabled?: boolean
  /** Listed but passed over, as a bot's own primary agent is. */
  skippedAgent?: FallbackAgentId
  label: string
}): React.JSX.Element {
  const t = useTranslate()
  const listRef = useRef<HTMLOListElement>(null)
  const addRef = useRef<HTMLButtonElement>(null)
  const focusAfter = useRef<Focus>(null)
  const addable = addableFallbackAgents(value)

  // A moved row's button keeps focus; a removed row hands it to the Add button.
  useEffect(() => {
    const focus = focusAfter.current
    focusAfter.current = null
    if (focus === 'add') {
      addRef.current?.focus()
    } else if (focus) {
      const row = listRef.current?.querySelector<HTMLElement>(`[data-agent="${focus.agent}"]`)
      const button = row?.querySelector<HTMLButtonElement>(`[data-control="${focus.control}"]`)
      ;(button && !button.disabled
        ? button
        : row?.querySelector<HTMLButtonElement>('button:enabled')
      )?.focus()
    }
  }, [value])

  const change = (next: FallbackAgentId[], focus: Focus): void => {
    focusAfter.current = focus
    onChange(next)
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {value.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.fallbackAgents.empty',
            'No fallback agents. A usage limit never moves a chat.'
          )}
        </p>
      ) : (
        <ol ref={listRef} aria-label={label} className="flex min-w-0 flex-col gap-1">
          {value.map((agent, index) => {
            const name = botAgentLabel(agent)
            const skipped = agent === skippedAgent
            return (
              <li
                key={agent}
                data-agent={agent}
                className="flex min-h-8 min-w-0 items-center gap-2 rounded-md border border-border/50 bg-muted/35 py-0.5 pr-0.5 pl-2 text-[13px]"
              >
                <span className="w-4 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                  {index + 1}
                </span>
                <AgentIcon agent={agent} size={14} />
                <span className={cn('min-w-0 flex-1 truncate', skipped && 'text-muted-foreground')}>
                  {name}
                  {skipped ? (
                    <span
                      className="ml-1.5 text-xs"
                      title={t(
                        'settings.fallbackAgents.skippedTitle',
                        'The primary agent is skipped'
                      )}
                    >
                      {t('settings.fallbackAgents.skippedShort', '(skipped)')}
                    </span>
                  ) : null}
                </span>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  data-control="up"
                  disabled={disabled || index === 0}
                  aria-label={t('settings.fallbackAgents.moveUp', 'Move {{agent}} up', {
                    agent: name
                  })}
                  onClick={() =>
                    change(moveFallbackAgent(value, index, -1), { agent, control: 'up' })
                  }
                >
                  <ArrowUp />
                </Button>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  data-control="down"
                  disabled={disabled || index === value.length - 1}
                  aria-label={t('settings.fallbackAgents.moveDown', 'Move {{agent}} down', {
                    agent: name
                  })}
                  onClick={() =>
                    change(moveFallbackAgent(value, index, 1), { agent, control: 'down' })
                  }
                >
                  <ArrowDown />
                </Button>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  data-control="remove"
                  disabled={disabled}
                  aria-label={t('settings.fallbackAgents.remove', 'Remove {{agent}}', {
                    agent: name
                  })}
                  onClick={() => {
                    const next = removeFallbackAgent(value, agent)
                    const neighbor = next[Math.min(index, next.length - 1)]
                    change(next, neighbor ? { agent: neighbor, control: 'remove' } : 'add')
                  }}
                >
                  <X />
                </Button>
              </li>
            )
          })}
        </ol>
      )}
      <div className="flex items-center gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              ref={addRef}
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || addable.length === 0}
            >
              <Plus className="size-3.5" />
              {t('settings.fallbackAgents.add', 'Add agent')}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="scrollbar-sleek max-h-72 overflow-y-auto">
            {addable.map((agent) => (
              <DropdownMenuItem
                key={agent}
                onSelect={() => change(addFallbackAgent(value, agent), 'add')}
              >
                <AgentIcon agent={agent} size={14} />
                {botAgentLabel(agent)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {value.length >= FALLBACK_AGENTS_MAX ? (
          <span className="text-xs text-muted-foreground">
            {t('settings.fallbackAgents.full', 'Up to {{count}} agents.', {
              count: FALLBACK_AGENTS_MAX
            })}
          </span>
        ) : null}
      </div>
    </div>
  )
}
