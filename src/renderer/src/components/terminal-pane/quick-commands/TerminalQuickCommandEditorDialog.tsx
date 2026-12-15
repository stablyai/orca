import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStore } from '../../../store/index'
import { getTerminalQuickCommandHostPromptMaxLength } from '@/lib/terminal/quick-commands/terminal-quick-command-host-prompt-limit'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { TerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import { TerminalQuickCommandDialog } from '@/components/terminal-quick-commands/TerminalQuickCommandDialog'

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
  const repos = useAppStore((store) => store.repos)
  const agentPromptMaxLength = useAppStoreWithHostStatuses((_state, statuses) =>
    getTerminalQuickCommandHostPromptMaxLength(statuses, hostId)
  )
  const hostRepos = hostId.startsWith('runtime:')
    ? repos.filter((repo) => getRepoExecutionHostId(repo) === hostId)
    : repos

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
