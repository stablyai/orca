import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { toast } from 'sonner'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store/index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { persistAgentLaunchTabOrder } from '@/lib/agent-session/launch/pane/launch-agent-tab-order'
import { createWebRuntimeSessionTerminalOnHost } from '@/runtime/hosted-terminals/creation/web-runtime-terminal-creation'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { AgentIcon } from '../icons/AgentIcon'
import {
  profileKey,
  useTerminalProfiles,
  parseEnvironment,
  type TerminalProfile
} from './terminal-profiles'

export function TerminalProfileItems({
  worktreeId,
  groupId,
  onFocus
}: {
  worktreeId: string
  groupId: string
  onFocus: (id: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const hostId = useAppStoreFields(workspaceOwnerKeys, (state) =>
    getKnownExecutionHostIdForWorktree(state, worktreeId)
  )
  const host = parseExecutionHostId(hostId)
  const environmentId = host?.kind === 'runtime' ? host.environmentId : null
  const { key, profiles } = useTerminalProfiles(environmentId)
  const visible = profiles.filter((p) => p.enabled)
  if (!host || host.kind === 'ssh' || !key || !visible.length) {
    return null
  }
  async function launch(p: TerminalProfile): Promise<void> {
    const store = useAppStore.getState()
    const env = parseEnvironment(p.environment)
    if (
      !env ||
      getKnownExecutionHostIdForWorktree(store, worktreeId) !== hostId ||
      key !== profileKey(store, environmentId)
    ) {
      toast.error(t('agentLaunch.profiles.changed', 'Host changed. Reopen the menu to try again.'))
      return
    }
    const command = [p.command.trim(), p.args.trim()].filter(Boolean).join(' ')
    const startup = {
      command,
      ...(Object.keys(env).length ? { env } : {}),
      ...(p.base ? { launchAgent: p.base } : {})
    }
    if (environmentId) {
      await createWebRuntimeSessionTerminalOnHost(
        {
          worktreeId,
          environmentId,
          targetGroupId: groupId,
          ...startup,
          preparedAgentCommand: true,
          viewMode: 'terminal'
        },
        { userAct: true }
      )
      return
    }
    const tab = store.createTab(worktreeId, groupId, undefined, {
      quickCommandLabel: p.name,
      pendingStartup: startup,
      ...(p.base ? { launchAgent: p.base } : {})
    })
    store.setActiveTabType('terminal', worktreeId)
    persistAgentLaunchTabOrder(worktreeId, tab.id)
    onFocus(tab.id)
  }
  return (
    <>
      {visible.map((p) => (
        <DropdownMenuItem
          variant="launch"
          key={p.id}
          onSelect={() => {
            void launch(p).catch(() =>
              toast.error(t('agentLaunch.profiles.failed', 'Could not open the terminal.'))
            )
          }}
        >
          {p.icon ? (
            <span className="w-4 truncate text-center">{p.icon}</span>
          ) : (
            <AgentIcon agent={p.base} />
          )}
          <span className="truncate">{p.name}</span>
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
    </>
  )
}
