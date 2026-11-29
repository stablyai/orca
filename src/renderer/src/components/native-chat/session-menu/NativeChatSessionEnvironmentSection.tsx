import { ArrowUpRight, FolderOpen, Monitor, Server } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { getRepoWorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'
import type { SessionMenuHost } from './native-chat-session-menu-hosts'
import type { NativeChatSessionWorkspace } from './use-native-chat-session-workspace'

export function SessionMenuHostIcon({
  kind,
  className
}: {
  kind: SessionMenuHost['kind']
  className: string
}): React.JSX.Element {
  const Icon = kind === 'local' ? Monitor : Server
  return <Icon className={className} aria-hidden="true" />
}

/** Where this chat runs and its folder; a new session opens the workspace composer, whose
 *  "Run on" picker lists every host, starting from this chat's project and host. */
export function NativeChatSessionEnvironmentSection({
  workspace,
  host,
  onDone
}: {
  workspace: NativeChatSessionWorkspace
  host: SessionMenuHost & { label: string }
  onDone: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const openNewSession = (): void => {
    const state = useAppStore.getState()
    const { repo } = workspace
    state.openModal('new-workspace-composer', {
      telemetrySource: 'unknown',
      ...(repo
        ? {
            initialRepoId: repo.id,
            initialWorkspaceTarget: getRepoWorkspaceCreationTargetHint(
              repo,
              state.projectHostSetups
            )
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
        <SessionMenuHostIcon kind={host.kind} className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">{host.label}</span>
      </div>
      {workspace.folder ? (
        <div
          className="mt-1 flex items-center gap-2 text-xs text-muted-foreground"
          title={workspace.folder}
        >
          <FolderOpen className="size-3.5 shrink-0" aria-hidden="true" />
          {/* Ellipsis at the start keeps the folder's own name in view. */}
          <span className="min-w-0 truncate text-left [direction:rtl]">
            <span dir="ltr">{workspace.folder}</span>
          </span>
        </div>
      ) : null}
      <button
        type="button"
        data-native-chat-session-new=""
        className="mt-2 inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={openNewSession}
      >
        {t(
          'components.native-chat.sessionMenu.newSessionElsewhere',
          'New session on another host…'
        )}
        <ArrowUpRight className="size-3" aria-hidden="true" />
      </button>
    </section>
  )
}
