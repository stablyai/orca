import { Play, Plus } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import type { TerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isTerminalAgentQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-commands'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import {
  getHostedTerminalQuickCommandKey,
  shouldShowTerminalQuickCommandHostOwnership,
  type TerminalQuickCommandMenuHost
} from '@/lib/terminal/quick-commands/use-terminal-quick-command-hosts'

type TerminalQuickCommandsSubmenuProps = {
  hosts: TerminalQuickCommandMenuHost[]
  hostLoadFailed: boolean
  hostOwnershipPending: boolean
  repoLabel: string | null
  /** Off where every command runs in a new tab, since that runs it even without Enter. */
  showInsertHint?: boolean
  onAdd: (hostId: ExecutionHostId) => void
  onClose: () => void
  onRun: (command: TerminalQuickCommand, historyId: string) => void
  onInsertPrompt?: (prompt: string) => void
  insertPromptDisabled?: boolean
}

type TerminalQuickCommandAddMenuItemsProps = {
  hosts: readonly Pick<TerminalQuickCommandMenuHost, 'hostId' | 'label'>[]
  hostLoadFailed: boolean
  hostOwnershipPending: boolean
  singleHostLabel?: string
  formatMultiHostLabel?: (hostLabel: string) => string
  onAdd: (hostId: ExecutionHostId) => void
  onClose: () => void
}

export function TerminalQuickCommandAddMenuItems({
  hosts,
  hostLoadFailed,
  hostOwnershipPending,
  singleHostLabel,
  formatMultiHostLabel,
  onAdd,
  onClose
}: TerminalQuickCommandAddMenuItemsProps): React.JSX.Element {
  const t = useTranslate()
  if (hostOwnershipPending) {
    return (
      <DropdownMenuItem disabled>
        {hostLoadFailed
          ? t(
              'auto.components.terminal.pane.TerminalQuickCommandsSubmenu.3ccc7981bb',
              'Host unavailable'
            )
          : t(
              'auto.components.terminal.pane.TerminalQuickCommandsSubmenu.54f29b7c0d',
              'Loading host…'
            )}
      </DropdownMenuItem>
    )
  }
  return (
    <>
      {hosts.map((host) => (
        <DropdownMenuItem
          key={host.hostId}
          onSelect={() => {
            // Force-close the dropdown before its add dialog mounts above it.
            onClose()
            onAdd(host.hostId)
          }}
        >
          <Plus />
          {hosts.length === 1
            ? (singleHostLabel ??
              t(
                'auto.components.terminal.pane.TerminalContextMenu.0a82b0608c',
                'Add Quick Command…'
              ))
            : (formatMultiHostLabel?.(host.label) ??
              t(
                'auto.components.terminal.pane.TerminalContextMenu.15dd899676',
                'Add to {{value0}}…',
                { value0: host.label }
              ))}
        </DropdownMenuItem>
      ))}
    </>
  )
}

export function TerminalQuickCommandsSubmenu({
  hosts,
  hostLoadFailed,
  hostOwnershipPending,
  repoLabel,
  showInsertHint = true,
  onAdd,
  onClose,
  onRun,
  onInsertPrompt,
  insertPromptDisabled
}: TerminalQuickCommandsSubmenuProps): React.JSX.Element {
  const t = useTranslate()
  const nonEmptyHosts = hosts.filter(
    (host) => host.repoCommands.length > 0 || host.globalCommands.length > 0
  )
  const showHostOwnership = shouldShowTerminalQuickCommandHostOwnership(hosts)
  const singleHost = hosts[0]
  const renderCommand = (hostId: ExecutionHostId, command: TerminalQuickCommand) =>
    isTerminalAgentQuickCommand(command) && onInsertPrompt ? (
      <DropdownMenuSub key={`${hostId}:${command.id}`}>
        <DropdownMenuSubTrigger>
          <AgentIcon agent={command.agent} size={14} />
          <span className="min-w-0 flex-1 truncate">{command.label}</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <DropdownMenuItem
            disabled={insertPromptDisabled}
            onSelect={() => onInsertPrompt(command.prompt)}
          >
            {t('quickCommands.insertIntoCurrentChat', 'Insert into current chat')}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => onRun(command, getHostedTerminalQuickCommandKey(hostId, command.id))}
          >
            {t('quickCommands.startNewAgent', 'Start new agent')}
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    ) : (
      <DropdownMenuItem
        key={`${hostId}:${command.id}`}
        onSelect={() => onRun(command, getHostedTerminalQuickCommandKey(hostId, command.id))}
      >
        {isTerminalAgentQuickCommand(command) ? (
          <span className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground">
            <AgentIcon agent={command.agent} size={14} />
          </span>
        ) : (
          <Play
            className="size-3.5 shrink-0 text-muted-foreground"
            fill="currentColor"
            strokeWidth={0}
          />
        )}
        <span className="min-w-0 flex-1 truncate">{command.label}</span>
        {showInsertHint && !isTerminalAgentQuickCommand(command) && !command.appendEnter ? (
          <DropdownMenuShortcut className="shrink-0">
            {t('auto.components.terminal.pane.TerminalContextMenu.c2f0b72b8d', 'Insert')}
          </DropdownMenuShortcut>
        ) : null}
      </DropdownMenuItem>
    )

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Play fill="currentColor" strokeWidth={0} />
        {t('auto.components.terminal.pane.TerminalContextMenu.ec85df5914', 'Quick Commands')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-60">
        {nonEmptyHosts.length > 0 ? (
          showHostOwnership ? (
            nonEmptyHosts.map((host, index) => (
              <div key={host.hostId}>
                {index > 0 ? <DropdownMenuSeparator /> : null}
                <DropdownMenuLabel className="truncate">{host.label}</DropdownMenuLabel>
                {[...host.repoCommands, ...host.globalCommands].map((command) =>
                  renderCommand(host.hostId, command)
                )}
              </div>
            ))
          ) : singleHost ? (
            <>
              {repoLabel && singleHost.repoCommands.length > 0 ? (
                <DropdownMenuLabel className="truncate">{repoLabel}</DropdownMenuLabel>
              ) : null}
              {singleHost.repoCommands.map((command) => renderCommand(singleHost.hostId, command))}
              {singleHost.repoCommands.length > 0 && singleHost.globalCommands.length > 0 ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>
                    {t('auto.components.terminal.pane.TerminalContextMenu.3ce594a4a0', 'Global')}
                  </DropdownMenuLabel>
                </>
              ) : null}
              {singleHost.globalCommands.map((command) =>
                renderCommand(singleHost.hostId, command)
              )}
            </>
          ) : null
        ) : (
          <DropdownMenuItem disabled className="text-muted-foreground">
            {t('auto.components.terminal.pane.TerminalContextMenu.9528a65ef8', 'No quick commands')}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <TerminalQuickCommandAddMenuItems
          hosts={hosts}
          hostLoadFailed={hostLoadFailed}
          hostOwnershipPending={hostOwnershipPending}
          onAdd={onAdd}
          onClose={onClose}
        />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
