// An ordered, editable fallback list: add, remove, move up or down and pick each row's model and
// effort, all by keyboard too.
import { useEffect, useRef } from 'react'
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { botAgentLabel } from '@/components/bots/core/bot-presentation'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { FALLBACK_AGENTS_MAX } from '#shared/settings/shared-fallback-agents'
import {
  fallbackEntryKey,
  isCurrentFallbackEntry,
  type FallbackAgentEntry
} from '#shared/settings/fallback-agent-entries'
import {
  addFallbackEntry,
  addableFallbackAgents,
  moveFallbackEntry,
  removeFallbackEntry,
  setFallbackEntryEffort,
  setFallbackEntryModel
} from './fallback-agent-list-edit'
import { FallbackEntryChoices } from './FallbackEntryChoices'

type Focus =
  | { index: number; control: 'up' | 'down' | 'remove' | 'model' | 'effort' }
  | 'add'
  | null

export function FallbackAgentListEditor({
  value,
  onChange,
  disabled = false,
  skipped,
  label,
  catalogTarget,
  hidden = 0
}: {
  value: readonly FallbackAgentEntry[]
  onChange: (next: FallbackAgentEntry[]) => void
  disabled?: boolean
  /** Listed but passed over, as a bot's own primary agent on its model is. */
  skipped?: { agent: string; model?: string }
  label: string
  /** The host that runs the list, whose listed models each row offers; null keeps the catalog's. */
  catalogTarget: RuntimeClientTarget | null
  /** Saved entries the list does not show but still count toward the cap. */
  hidden?: number
}): React.JSX.Element {
  const t = useTranslate()
  const listRef = useRef<HTMLOListElement>(null)
  const addRef = useRef<HTMLButtonElement>(null)
  const focusAfter = useRef<Focus>(null)
  const addable = addableFallbackAgents(value, hidden)

  // A moved or re-picked row's control keeps focus; a removed row hands it to the Add button.
  useEffect(() => {
    const focus = focusAfter.current
    focusAfter.current = null
    if (focus === 'add') {
      addRef.current?.focus()
    } else if (focus) {
      const row = listRef.current?.querySelector<HTMLElement>(`[data-index="${focus.index}"]`)
      const button = row?.querySelector<HTMLButtonElement>(`[data-control="${focus.control}"]`)
      ;(button && !button.disabled
        ? button
        : row?.querySelector<HTMLButtonElement>('button:enabled')
      )?.focus()
    }
  }, [value])

  const change = (next: FallbackAgentEntry[], focus: Focus): void => {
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
          {value.map((entry, index) => {
            const { agent } = entry
            const name = botAgentLabel(agent)
            const isSkipped = skipped !== undefined && isCurrentFallbackEntry(entry, skipped)
            return (
              <li
                key={fallbackEntryKey(entry)}
                data-index={index}
                className="flex min-h-8 min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md border border-border/50 bg-muted/35 py-0.5 pr-0.5 pl-2 text-[13px]"
              >
                {/* The pickers wrap under the name where the row is too narrow for both. */}
                <div className="flex min-w-[8rem] flex-1 items-center gap-2">
                  <span className="w-4 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                    {index + 1}
                  </span>
                  <AgentIcon agent={agent} size={14} />
                  <span
                    className={cn('min-w-0 flex-1 truncate', isSkipped && 'text-muted-foreground')}
                  >
                    {name}
                    {isSkipped ? (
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
                </div>
                <div className="ml-auto flex items-center gap-1">
                  <FallbackEntryChoices
                    list={value}
                    index={index}
                    agentName={name}
                    disabled={disabled}
                    catalogTarget={catalogTarget}
                    onModel={(model) =>
                      change(setFallbackEntryModel(value, index, model), {
                        index,
                        control: 'model'
                      })
                    }
                    onEffort={(effort) =>
                      change(setFallbackEntryEffort(value, index, effort), {
                        index,
                        control: 'effort'
                      })
                    }
                  />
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
                      change(moveFallbackEntry(value, index, -1), {
                        index: index - 1,
                        control: 'up'
                      })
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
                      change(moveFallbackEntry(value, index, 1), {
                        index: index + 1,
                        control: 'down'
                      })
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
                      const next = removeFallbackEntry(value, index)
                      change(
                        next,
                        next.length
                          ? { index: Math.min(index, next.length - 1), control: 'remove' }
                          : 'add'
                      )
                    }}
                  >
                    <X />
                  </Button>
                </div>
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
          <DropdownMenuContent align="start">
            {addable.map((agent) => (
              <DropdownMenuItem
                key={agent}
                onSelect={() => change(addFallbackEntry(value, agent, hidden), 'add')}
              >
                <AgentIcon agent={agent} size={14} />
                {botAgentLabel(agent)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {value.length + hidden >= FALLBACK_AGENTS_MAX ? <FallbackListFullNote /> : null}
      </div>
    </div>
  )
}

function FallbackListFullNote(): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className="text-xs text-muted-foreground">
      {t('settings.fallbackAgents.full', 'Up to {{count}} agents.', { count: FALLBACK_AGENTS_MAX })}
    </span>
  )
}
