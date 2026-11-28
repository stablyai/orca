import { useMemo } from 'react'
import { Check, FolderOpen, Monitor, Plus, Server } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { useSidebarHostScopeOptions } from '@/components/sidebar/worktree-list/controls/use-sidebar-host-scope-options'
import { getRepoWorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'
import type { SidebarHostOption } from '@/components/sidebar/worktree-list/controls/sidebar-host-options'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { sessionMenuHostRows } from './native-chat-session-menu-hosts'
import type { NativeChatSessionWorkspace } from './use-native-chat-session-workspace'

export function sessionMenuHostLabel(option: Pick<SidebarHostOption, 'kind' | 'label'>): string {
  return option.kind === 'local' ? translateLocalExecutionHostLabel(option.label) : option.label
}

function HostIcon({ kind }: { kind: SidebarHostOption['kind'] }): React.JSX.Element {
  const Icon = kind === 'local' ? Monitor : Server
  return <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
}

/** Where this chat runs, and a new session on any host this project can use. */
export function NativeChatSessionEnvironmentSection({
  workspace,
  onDone
}: {
  workspace: NativeChatSessionWorkspace
  onDone: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { hostOptions } = useSidebarHostScopeOptions()
  const rows = useMemo(
    () => sessionMenuHostRows(hostOptions, workspace.hostId),
    [hostOptions, workspace.hostId]
  )
  const current = rows.find((row) => row.current)
  const projectHostSetups = useAppStore((s) => s.projectHostSetups)
  const openNewSession = (hostId: ExecutionHostId | null): void => {
    const { repo } = workspace
    useAppStore.getState().openModal('new-workspace-composer', {
      telemetrySource: 'unknown',
      ...(repo
        ? {
            initialRepoId: repo.id,
            initialWorkspaceTarget: {
              ...getRepoWorkspaceCreationTargetHint(repo, projectHostSetups),
              ...(hostId ? { hostId, projectHostSetupId: null } : {})
            }
          }
        : {})
    })
    onDone()
  }
  return (
    <section data-native-chat-session-environment="" className="px-3 py-2.5">
      <h3 className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
        {t('components.native-chat.sessionMenu.environment', 'Environment')}
      </h3>
      <div className="mt-1.5 flex items-center gap-2 text-sm text-foreground">
        <HostIcon kind={current?.option.kind ?? 'local'} />
        <span className="min-w-0 truncate">
          {current ? sessionMenuHostLabel(current.option) : translateLocalExecutionHostLabel()}
        </span>
      </div>
      {workspace.folder ? (
        <div
          className="mt-1 flex items-center gap-2 text-xs text-muted-foreground"
          title={workspace.folder}
        >
          <FolderOpen className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate [direction:rtl] text-left">{workspace.folder}</span>
        </div>
      ) : null}
      <p className="mt-3 text-xs text-muted-foreground">
        {t('components.native-chat.sessionMenu.newSessionOn', 'New session on')}
      </p>
      <ul className="mt-1 space-y-0.5">
        {(workspace.repo ? rows : rows.filter((row) => row.current)).map(
          ({ option, current: isCurrent, available }) => (
            <li key={option.id}>
              <button
                type="button"
                disabled={!available}
                data-native-chat-session-host={option.id}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50',
                  isCurrent ? 'text-foreground' : 'text-muted-foreground'
                )}
                onClick={() => openNewSession(workspace.repo ? option.id : null)}
              >
                <HostIcon kind={option.kind} />
                <span className="min-w-0 flex-1 truncate">{sessionMenuHostLabel(option)}</span>
                {isCurrent ? (
                  <Check className="size-3.5 shrink-0" aria-hidden="true" />
                ) : option.detail && option.kind !== 'local' ? (
                  <span className="max-w-[45%] shrink-0 truncate text-2xs text-muted-foreground">
                    {option.detail}
                  </span>
                ) : null}
              </button>
            </li>
          )
        )}
        {rows.length === 0 ? (
          <li>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm text-muted-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => openNewSession(null)}
            >
              <Plus className="size-3.5 shrink-0" aria-hidden="true" />
              {t('components.native-chat.sessionMenu.newWorkspace', 'New workspace…')}
            </button>
          </li>
        ) : null}
      </ul>
    </section>
  )
}
