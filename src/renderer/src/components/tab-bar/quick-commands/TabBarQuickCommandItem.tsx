import type { TerminalCommandQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import { useId, type MouseEvent, type PointerEvent } from 'react'
import { Check, Copy, Pencil, Play, SquareTerminal, Trash2 } from 'lucide-react'
import {
  getTerminalQuickCommandBody,
  isTerminalAgentQuickCommand
} from '#shared/terminal/quick-commands/terminal-quick-commands'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import type { HostedTerminalQuickCommand } from '@/lib/terminal/quick-commands/use-terminal-quick-command-hosts'
import { cn } from '@/lib/class-names'

type TabBarQuickCommandItemProps = {
  entry: HostedTerminalQuickCommand
  showHostLabel: boolean
  selected?: boolean
  position?: number
  totalCount?: number
  onHighlight?: () => void
  onActiveElementChange?: (element: HTMLDivElement | null) => void
  onRunInTerminal?: (command: TerminalCommandQuickCommand) => void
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
  position,
  totalCount,
  onHighlight,
  onActiveElementChange,
  onRunInTerminal,
  onRun,
  onEdit,
  onDelete
}: TabBarQuickCommandItemProps): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const { command } = entry
  const body = getTerminalQuickCommandBody(command)
  const { canCopy, copyText, status } = useClipboardTextCopyFeedback(body)

  const terminalCommand = isTerminalAgentQuickCommand(command) ? null : command
  const terminalLabel = terminalCommand?.appendEnter
    ? t('tabBar.quickCommands.run', 'Run {{name}} in active terminal', { name: command.label })
    : t('tabBar.quickCommands.insert', 'Insert {{name}} into active terminal', {
        name: command.label
      })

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
      className="group/qc mx-1 my-0.5 flex cursor-pointer items-center gap-2 rounded-[7px] px-2 py-1.5 text-[12px] leading-5 data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground"
    >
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
            <span className="shrink-0 text-[11px] text-muted-foreground">{entry.hostLabel}</span>
          ) : null}
        </span>
        <span className="block truncate font-mono text-[11px] text-muted-foreground">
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
        className="flex shrink-0 items-center gap-0.5 can-hover:opacity-0 transition-opacity focus-within:opacity-100 group-hover/qc:opacity-100 group-data-[selected=true]/qc:opacity-100"
      >
        {terminalCommand && onRunInTerminal ? (
          <button
            type="button"
            data-quick-command-pane=""
            onPointerDown={stopRowSelect}
            onClick={(event) => {
              stopRowSelect(event)
              onRunInTerminal(terminalCommand)
            }}
            className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
            aria-label={terminalLabel}
            title={terminalLabel}
          >
            <SquareTerminal className="size-3" />
          </button>
        ) : null}
        <button
          type="button"
          disabled={!canCopy}
          onPointerDown={stopRowSelect}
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
    </div>
  )
}
