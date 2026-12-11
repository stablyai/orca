import { useId, type MouseEvent, type PointerEvent } from 'react'
import { Check, Copy, Pencil, Play, Trash2 } from 'lucide-react'
import {
  getTerminalQuickCommandBody,
  isTerminalAgentQuickCommand
} from '../../../../../shared/terminal/quick-commands/terminal-quick-commands'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { Item as DropdownMenuItem } from 'radix-ui/dropdown-menu'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import type { HostedTerminalQuickCommand } from '@/lib/terminal/quick-commands/use-terminal-quick-command-hosts'
import { cn } from '@/lib/class-names'

type TabBarQuickCommandItemProps = {
  entry: HostedTerminalQuickCommand
  showHostLabel: boolean
  selected?: boolean
  menuItem?: boolean
  position?: number
  totalCount?: number
  onHighlight?: () => void
  onActiveElementChange?: (element: HTMLDivElement | null) => void
  onRun: () => void
  onEdit: () => void
  onDelete: () => void
}

function stopRowSelect(event: MouseEvent | PointerEvent): void {
  // Why: nested actions must preserve search focus without running the command.
  event.preventDefault()
  event.stopPropagation()
}

export function TabBarQuickCommandItem({
  entry,
  showHostLabel,
  selected = false,
  menuItem = false,
  position,
  totalCount,
  onHighlight,
  onActiveElementChange,
  onRun,
  onEdit,
  onDelete
}: TabBarQuickCommandItemProps): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const { command } = entry
  const body = getTerminalQuickCommandBody(command)
  const { canCopy, copyText, status } = useClipboardTextCopyFeedback(body)
  const bodyId = `${id}-body`
  const hostId = `${id}-host`

  const copyLabel =
    status === 'copied'
      ? t('auto.components.tab.bar.TabBarQuickCommandsButton.8d525e5f15', 'Copied')
      : status === 'failed'
        ? t('auto.components.tab.bar.TabBarQuickCommandsButton.53b17a4b1b', "Couldn't copy")
        : canCopy
          ? t('auto.components.tab.bar.TabBarQuickCommandsButton.a9a564b7e7', 'Copy {{value0}}', {
              value0: command.label
            })
          : t('auto.components.tab.bar.TabBarQuickCommandsButton.69a1441a21', 'Nothing to copy')

  const rowClassName =
    'group/qc mx-1 my-0.5 flex cursor-pointer items-center gap-2 rounded-[7px] px-2 py-1.5 text-[12px] leading-5 data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground'
  const contents = (
    <>
      {isTerminalAgentQuickCommand(command) ? (
        <span className="shrink-0 text-muted-foreground">
          <AgentIcon agent={command.agent} size={12} />
        </span>
      ) : (
        <Play
          className="size-3 shrink-0 text-muted-foreground"
          fill="currentColor"
          strokeWidth={0}
        />
      )}
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">
            {command.label}
          </span>
          {showHostLabel ? (
            <span
              id={menuItem ? hostId : undefined}
              className="shrink-0 text-[11px] text-muted-foreground"
            >
              {entry.hostLabel}
            </span>
          ) : null}
        </span>
        <span
          id={menuItem ? bodyId : undefined}
          className="block truncate font-mono text-[11px] text-muted-foreground"
        >
          {isTerminalAgentQuickCommand(command)
            ? `${getAgentLabel(command.agent)}: ${command.prompt}`
            : command.command}
        </span>
      </span>
      <span
        role="group"
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.stopPropagation()
          }
        }}
        aria-label={t(
          'auto.components.tab.bar.TabBarQuickCommandsButton.192a4616a5',
          'Quick command actions'
        )}
        className={cn(
          'flex shrink-0 items-center gap-0.5 can-hover:opacity-0 transition-opacity group-hover/qc:opacity-100 group-data-[selected=true]/qc:opacity-100',
          menuItem && 'group-focus/qc:opacity-100 group-focus/qc-menu:opacity-100'
        )}
      >
        <button
          type="button"
          disabled={!canCopy}
          onPointerDown={stopRowSelect}
          onPointerUp={stopRowSelect}
          onClick={(event) => {
            stopRowSelect(event)
            void copyText()
          }}
          className={cn(
            'cursor-pointer rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent',
            status === 'copied' && 'text-status-success',
            status === 'failed' && 'text-destructive'
          )}
          aria-label={copyLabel}
          title={copyLabel}
        >
          {status === 'copied' ? <Check className="size-3" /> : <Copy className="size-3" />}
        </button>
        <button
          type="button"
          onPointerDown={stopRowSelect}
          onPointerUp={stopRowSelect}
          onClick={(event) => {
            stopRowSelect(event)
            onEdit()
          }}
          className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label={t(
            'auto.components.tab.bar.TabBarQuickCommandsButton.15529ede69',
            'Edit {{value0}}',
            { value0: command.label }
          )}
        >
          <Pencil className="size-3" />
        </button>
        <button
          type="button"
          onPointerDown={stopRowSelect}
          onPointerUp={stopRowSelect}
          onClick={(event) => {
            stopRowSelect(event)
            onDelete()
          }}
          className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-accent hover:text-destructive"
          aria-label={t(
            'auto.components.tab.bar.TabBarQuickCommandsButton.196593b6a9',
            'Remove {{value0}}',
            { value0: command.label }
          )}
        >
          <Trash2 className="size-3" />
        </button>
      </span>
    </>
  )
  if (menuItem) {
    return (
      <DropdownMenuItem
        className={cn(
          rowClassName,
          // The menu surface retains focus when opened with the mouse.
          'outline-none focus:bg-accent focus:text-accent-foreground group-focus/qc-menu:bg-accent group-focus/qc-menu:text-accent-foreground'
        )}
        aria-describedby={showHostLabel ? `${bodyId} ${hostId}` : bodyId}
        aria-label={t(
          'auto.components.tab.bar.TabBarQuickCommandsButton.b775303755',
          'Run quick command: {{value0}}',
          { value0: command.label }
        )}
        textValue={command.label}
        onSelect={onRun}
      >
        {contents}
      </DropdownMenuItem>
    )
  }
  return (
    <div
      ref={selected ? onActiveElementChange : undefined}
      id={id}
      role="option"
      aria-selected={selected}
      aria-posinset={position}
      aria-setsize={totalCount}
      data-selected={selected}
      data-value={entry.key}
      onPointerMove={onHighlight}
      onClick={onRun}
      className={rowClassName}
    >
      {contents}
    </div>
  )
}
