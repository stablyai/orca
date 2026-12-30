import type { ComponentType } from 'react'
import { FolderOpen, Globe, Monitor, Plus } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export type AddRepoLocalStartActionHandlers = {
  onBrowse: () => void
  onOpenCloneStep: () => void
  onOpenRemoteStep: () => void
  onOpenCreateStep: () => void
  browseHostKind?: 'local' | 'runtime'
  /** A paired server is selected, whose own SSH hosts the dialog explains instead of offering. */
  offersServerSshHosts?: boolean
  /** This client reaches those hosts through the server, so their projects can be added here. */
  reachesServerSshHosts?: boolean
}

export type AddRepoLocalStartAction = {
  kind: 'browse' | 'clone' | 'remote' | 'create'
  icon: ComponentType<{ className?: string }>
  title: string
  description: string
  disabled?: boolean
  onClick: () => void
}

export function getAddRepoLocalStartActions(
  {
    onBrowse,
    onOpenCloneStep,
    onOpenRemoteStep,
    onOpenCreateStep,
    browseHostKind = 'local',
    offersServerSshHosts = false,
    reachesServerSshHosts = false
  }: AddRepoLocalStartActionHandlers,
  t: Translate = translate
): {
  primaryAction: AddRepoLocalStartAction
  secondaryActions: AddRepoLocalStartAction[]
} {
  const primaryAction = {
    kind: 'browse' as const,
    icon: FolderOpen,
    title: t('auto.components.sidebar.add.repo.local.start.actions.2281fdc8c7', 'Browse folder'),
    description:
      browseHostKind === 'runtime'
        ? t(
            'auto.components.sidebar.add.repo.local.start.actions.runtimeBrowseDescription',
            'Existing Git repository or folder on this host'
          )
        : t(
            'auto.components.sidebar.add.repo.local.start.actions.fb4fc5380e',
            'Local project, Git repo, or folder with many repos'
          ),
    onClick: onBrowse
  }

  // A server's SSH projects live on that host's own server; where this client can't reach one, explain the route.
  const remote = offersServerSshHosts
    ? {
        kind: 'remote' as const,
        icon: Monitor,
        title: t(
          'auto.components.sidebar.add.repo.local.start.actions.serverSshTitle',
          "Project on this server's SSH host"
        ),
        description: reachesServerSshHosts
          ? t(
              'projects.add.serverSshHost.description',
              'Git repository or folder on a host this server connects to'
            )
          : t(
              'auto.components.sidebar.add.repo.local.start.actions.serverSshManagedServerGuidance',
              "Not available through another server. Connect to that host's managed Orca server directly, or open a folder on this server."
            ),
        ...(reachesServerSshHosts ? {} : { disabled: true }),
        onClick: onOpenRemoteStep
      }
    : null
  const clone = {
    kind: 'clone' as const,
    icon: Globe,
    title: t('auto.components.sidebar.add.repo.local.start.actions.7edb8ebe24', 'Clone from URL'),
    description: t(
      'auto.components.sidebar.add.repo.local.start.actions.5f9ffac036',
      'Clone a remote Git repository'
    ),
    onClick: onOpenCloneStep
  }
  const create = {
    kind: 'create' as const,
    icon: Plus,
    title: t(
      'auto.components.sidebar.add.repo.local.start.actions.c709860596',
      'Create new project'
    ),
    description: t(
      'auto.components.sidebar.add.repo.local.start.actions.d72789705e',
      'Start from an empty folder'
    ),
    onClick: onOpenCreateStep
  }

  const secondaryActions = remote ? [clone, remote, create] : [clone, create]

  return { primaryAction, secondaryActions }
}
