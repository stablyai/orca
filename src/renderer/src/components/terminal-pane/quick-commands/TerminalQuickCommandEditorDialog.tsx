import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getTerminalQuickCommandHostPromptMaxLength } from '@/lib/terminal/quick-commands/terminal-quick-command-host-prompt-limit'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { TerminalQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import { TerminalQuickCommandDialog } from '@/components/terminal-quick-commands/TerminalQuickCommandDialog'
import { getQuickCommandScopeRepos } from '@/lib/terminal/quick-commands/quick-command-scope-repos'

export function TerminalQuickCommandEditorDialog({
  command,
  hostId,
  onOpenChange,
  onSave,
  onCloseAutoFocus
}: {
  command: TerminalQuickCommand
  hostId: ExecutionHostId
  onOpenChange: (open: boolean) => void
  onSave: (command: TerminalQuickCommand) => Promise<boolean>
  onCloseAutoFocus?: (event: Event) => void
}): React.JSX.Element {
  const repos = useAppStoreKey('repos')
  const agentPromptMaxLength = useAppStoreWithHostStatuses((_state, statuses) =>
    getTerminalQuickCommandHostPromptMaxLength(statuses, hostId)
  )
  const hostRepos = getQuickCommandScopeRepos(repos, hostId)

  return (
    <TerminalQuickCommandDialog
      open
      mode="add"
      command={command}
      hostId={hostId}
      repos={hostRepos}
      agentPromptMaxLength={agentPromptMaxLength}
      onOpenChange={onOpenChange}
      onSave={onSave}
      onCloseAutoFocus={onCloseAutoFocus}
    />
  )
}
