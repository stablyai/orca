import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { FolderGit2, GitBranch, Plus } from 'lucide-react-native'
import type { Repo } from '../../../../src/shared/repository/repo-types'
import { projectGroupIdFromRepoId } from '../../../../src/shared/folder-workspaces/folder-workspace-worktree'
import { getRepoExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { WORKTREE_CREATE_EXACT_NAME_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { ScrollView } from '../../ui/primitives'
import { EmptyState } from '../../ui/components/EmptyState'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { Spinner } from '../../ui/components/Progress'
import { Icon } from '../../ui/icon'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useHostQuery } from '../../query/host-query'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  scopeRpcClientToExecutionHost,
  workspaceRouteExecutionHost
} from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { FolderListRow } from './mobile-folder-attached-worktrees'
import {
  isFolderRepoCreateBusy,
  subscribeFolderRepoCreates,
  type FolderRepoTarget
} from './folder-repo-worktree-create'
import {
  folderSourceCatalogQuery,
  selectFolderSourceRepos,
  serverFolderSourceCatalogQuery
} from './folder-source-repos-query'

const NO_INPUT = {}

type Props = {
  hostId: string
  folder: FolderListRow
  /** The paired desktop's capabilities. */
  desktopCapabilities: readonly string[]
  /** The capabilities of the host the folder lives on: the desktop's, or its server's. */
  folderHostCapabilities: readonly string[]
  /** On screen and on top; the repository read waits for it. */
  observing: boolean
  /** The header's refresh reads the repositories too. */
  refreshers: Set<() => void>
  onCreate: (repo: Repo, target: FolderRepoTarget, client: RpcClient, name: string) => void
  bottomInset: number
}

/** A folder with no attached worktrees: desktop's copy, then one create card per repository. */
export function MobileFolderEmptyState(props: Props) {
  const { hostId, folder, desktopCapabilities, folderHostCapabilities, observing, refreshers } =
    props
  const t = useMobileTranslation()
  const { client: desktopClient, state } = useHostClient(hostId)
  // A relayed server's folder is created on that server, through the desktop.
  const routeHost = workspaceRouteExecutionHost(desktopClient, desktopCapabilities, folder.hostId)
  const server = routeHost?.startsWith('runtime:') ? routeHost : undefined
  // Only exact-name creates land as named; a server's rows also need a desktop new enough to relay its folder lineage.
  const canCreate =
    state === 'connected' &&
    routeHost !== null &&
    folderHostCapabilities.includes(WORKTREE_CREATE_EXACT_NAME_RUNTIME_CAPABILITY) &&
    (!server || desktopCapabilities.includes(WORKTREE_CREATE_EXACT_NAME_RUNTIME_CAPABILITY))
  const createClient = useMemo(
    () =>
      desktopClient && server
        ? scopeRpcClientToExecutionHost(desktopClient, server)
        : desktopClient,
    [desktopClient, server]
  )
  const catalog = useHostQuery(
    server ? serverFolderSourceCatalogQuery : folderSourceCatalogQuery,
    { hostId, client: canCreate ? createClient : null },
    { exec: server ?? 'local' },
    NO_INPUT,
    { enabled: canCreate, subscribed: observing }
  )
  const refetchCatalog = catalog.refetch
  useEffect(() => {
    if (!canCreate) {
      return
    }
    const refresh = () => void refetchCatalog()
    refreshers.add(refresh)
    return () => {
      refreshers.delete(refresh)
    }
  }, [canCreate, refetchCatalog, refreshers])
  const repos = useMemo(
    () =>
      canCreate
        ? selectFolderSourceRepos(catalog.data, projectGroupIdFromRepoId(folder.repoId))
        : [],
    [canCreate, catalog.data, folder.repoId]
  )
  const name = folder.displayName.trim()
  const catalogFailed = canCreate && catalog.data === undefined && catalog.error !== null

  return (
    <ScrollView
      contentContainerClassName="grow"
      contentContainerStyle={{ paddingBottom: props.bottomInset }}
    >
      <EmptyState
        icon={GitBranch}
        title={t('sourceControl.folder.emptyTitle', 'No attached worktrees yet')}
        body={t(
          'sourceControl.folder.emptyCopy',
          'Worktrees created from this workspace will show up here.'
        )}
        action={
          catalogFailed
            ? {
                label: t('sourceControl.folder.loadReposRetry', 'Load repositories'),
                onPress: () => void refetchCatalog()
              }
            : undefined
        }
        className="py-12"
      />
      {repos.length > 0 && createClient && name ? (
        <ListSection
          variant="plain"
          header={t('sourceControl.folder.createSection', 'Create a worktree')}
        >
          {repos.map((repo) => {
            const target: FolderRepoTarget = {
              hostId,
              executionHost: server,
              folderWorktreeId: folder.worktreeId,
              repoId: repo.id
            }
            return (
              <FolderRepoCreateRow
                key={`${getRepoExecutionHostId(repo)}\0${repo.id}`}
                target={target}
                repo={repo}
                onPress={() => props.onCreate(repo, target, createClient, name)}
              />
            )
          })}
        </ListSection>
      ) : null}
    </ScrollView>
  )
}

function FolderRepoCreateRow(props: { target: FolderRepoTarget; repo: Repo; onPress: () => void }) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const busy = useSyncExternalStore(subscribeFolderRepoCreates, () =>
    isFolderRepoCreateBusy(props.target)
  )
  return (
    <ListRow
      title={props.repo.displayName}
      leading={{ kind: 'icon', icon: FolderGit2 }}
      trailing={busy ? <Spinner /> : <Icon icon={Plus} size={20} color={colors.mutedForeground} />}
      // A create in flight takes no second press.
      onPress={busy ? undefined : props.onPress}
      accessibilityLabel={t('sourceControl.folder.createIn', 'Create a worktree in {{repo}}', {
        repo: props.repo.displayName
      })}
    />
  )
}
