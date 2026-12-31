import { Play } from 'lucide-react'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { selectStartableStoppedWslDistro } from '@/components/wsl-host-stopped/use-stopped-wsl-host'
import { useTranslate } from '@/i18n/use-translate'
import { startWslHostAndReloadProjects } from '@/runtime/hosts/wsl/wsl-host-user-start'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  getWorktreeExecutionHostId,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import type { SidebarThread } from '../thread-record'

/** Start for a thread on a stopped WSL host; mounted only in the open menu. */
export function ThreadStartWslHostMenuItem({
  thread: { worktree, repo }
}: {
  thread: SidebarThread
}): React.JSX.Element | null {
  const t = useTranslate()
  const host = parseExecutionHostId(getWorktreeExecutionHostId(worktree, repo ?? undefined))
  const environmentId = host?.kind === 'runtime' ? host.environmentId : null
  const distro = useAppStoreFields(
    [
      'runtimeEnvironments',
      'settings',
      'wslBridgeOffline',
      'wslHostServerFiles',
      'wslHostStatuses'
    ],
    (state) => selectStartableStoppedWslDistro(state, environmentId)
  )
  return environmentId && distro ? (
    <>
      <ContextMenuItem onSelect={() => void startWslHostAndReloadProjects(environmentId)}>
        <Play />
        {t('components.native-chat.hostOutage.startDistro', 'Start {{distro}}', { distro })}
      </ContextMenuItem>
      <ContextMenuSeparator />
    </>
  ) : null
}
