// An ordered, editable fallback list: add, remove, move up or down and pick each row's model and
// effort, all by keyboard too.
import { useEffect, useRef, useState } from 'react'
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
import {
  FALLBACK_AGENTS_MAX,
  type FallbackAgentId
} from '#shared/bots/fallback/shared-fallback-agents'
import {
  fallbackEntryKey,
  isCurrentFallbackEntry,
  type FallbackAgentEntry
} from '#shared/bots/fallback/fallback-agent-entries'
import {
  addFallbackEntry,
  addFallbackEntryOnModel,
  addableFallbackAgents,
  fallbackAddNeedsModel,
  moveFallbackEntry,
  removeFallbackEntry,
  setFallbackEntryEffort,
  setFallbackEntryModel
} from './fallback-agent-list-edit'
import { FallbackEntryChoices } from './FallbackEntryChoices'
import { FallbackCustomModelInput } from './FallbackCustomModelInput'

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
  // An agent whose listed models are all used gets a new row only on a typed model.
  const [typingFor, setTypingFor] = useState<FallbackAgentId | null>(null)
  const typing = typingFor && fallbackAddNeedsModel(value, typingFor, hidden) ? typingFor : null

  // A moved or re-picked row's control keeps focus; a removed row hands it to the Add button.
  useEffect(() => {
    const focus = focusAfter.current
    focusAfter.current = null
    if (focus === 'add' && typing) {
      return
    }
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
  }, [value, typing])

  const change = (next: FallbackAgentEntry[], focus: Focus): void => {
    focusAfter.current = focus
    onChange(next)
  }
  // Filling the list disables Add, so its new last row takes focus instead.
  const changeByAdding = (next: FallbackAgentEntry[]): void =>
    change(
      next,
      next.length + hidden >= FALLBACK_AGENTS_MAX
        ? { index: next.length - 1, control: 'model' }
        : 'add'
    )

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {value.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('settings.fallbackAgents.empty', 'No fallback agents.')}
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
      {typing ? (
        <NewFallbackRowModel
          list={value}
          agent={typing}
          disabled={disabled}
          onSave={(model) => {
            setTypingFor(null)
            changeByAdding(addFallbackEntryOnModel(value, typing, model, hidden))
          }}
          onCancel={() => {
            focusAfter.current = 'add'
            setTypingFor(null)
          }}
        />
      ) : null}
      <div className="flex items-center gap-2">
        <AddFallbackAgentMenu
          buttonRef={addRef}
          agents={addable}
          disabled={disabled || typing !== null}
          onPick={(agent) => {
            if (fallbackAddNeedsModel(value, agent, hidden)) {
              setTypingFor(agent)
              return 'typing'
            }
            const next = addFallbackEntry(value, agent, hidden)
            changeByAdding(next)
            return next.length + hidden >= FALLBACK_AGENTS_MAX ? 'filled' : 'added'
          }}
        />
        {value.length + hidden >= FALLBACK_AGENTS_MAX ? <FallbackListFullNote /> : null}
      </div>
    </div>
  )
}

/** A new row of `agent` that waits for its typed model before it joins the list. */
function NewFallbackRowModel({
  list,
  agent,
  disabled,
  onSave,
  onCancel
}: {
  list: readonly FallbackAgentEntry[]
  agent: FallbackAgentId
  disabled: boolean
  onSave: (model: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const name = botAgentLabel(agent)
  return (
    <div className="flex min-h-8 min-w-0 flex-wrap items-center gap-2 rounded-md border border-border/50 bg-muted/35 py-0.5 pr-0.5 pl-2 text-[13px]">
      <AgentIcon agent={agent} size={14} />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <FallbackCustomModelInput
        list={[...list, { agent }]}
        index={list.length}
        agentName={name}
        disabled={disabled}
        onSave={onSave}
        onCancel={onCancel}
      />
    </div>
  )
}

/** The Add agent menu; a pick that opens a typed-model row or fills the list focuses that row, not
 *  the button. */
function AddFallbackAgentMenu({
  buttonRef,
  agents,
  disabled,
  onPick
}: {
  buttonRef: React.RefObject<HTMLButtonElement | null>
  agents: readonly FallbackAgentId[]
  disabled: boolean
  onPick: (agent: FallbackAgentId) => 'typing' | 'filled' | 'added'
}): React.JSX.Element {
  const t = useTranslate()
  const focusedRow = useRef(false)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={buttonRef}
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || agents.length === 0}
        >
          <Plus className="size-3.5" />
          {t('settings.fallbackAgents.add', 'Add agent')}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        onCloseAutoFocus={(event) => {
          if (focusedRow.current) {
            focusedRow.current = false
            event.preventDefault()
          }
        }}
      >
        {agents.map((agent) => (
          <DropdownMenuItem
            key={agent}
            onSelect={() => {
              focusedRow.current = onPick(agent) !== 'added'
            }}
          >
            <AgentIcon agent={agent} size={14} />
            {botAgentLabel(agent)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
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
