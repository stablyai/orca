import {
  ChevronDown,
  Cloud,
  Folder,
  FolderPlus,
  GitBranch,
  Link2,
  Loader2,
  Plus,
  RefreshCw
} from 'lucide-react'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '../../../ui/dropdown-menu'
import type { RemoteFolderScanAvailability } from './project-member-folder-scan'

type ProjectMembersAddMenuProps = {
  repo: Repo
  isLocalHost: boolean
  isRemoteRuntimeHost: boolean
  remoteHostLabel: string
  remoteScanAvailability: RemoteFolderScanAvailability
  availableRepos: readonly Repo[]
  saving: boolean
  scanning: boolean
  onBrowseFromDisk: () => void
  onScanFolderRepositories: () => void
  onLinkExistingRepo: (candidate: Repo) => void
}

export function ProjectMembersAddMenu({
  repo,
  isLocalHost,
  isRemoteRuntimeHost,
  remoteHostLabel,
  remoteScanAvailability,
  availableRepos,
  saving,
  scanning,
  onBrowseFromDisk,
  onScanFolderRepositories,
  onLinkExistingRepo
}: ProjectMembersAddMenuProps): React.JSX.Element {
  const t = useTranslate()
  const isFolder = isFolderRepo(repo)
  const remoteDisabledDetail =
    remoteScanAvailability === 'offline'
      ? t('settings.project.members.remoteScanOffline', 'Reconnect {{host}} to scan folders', {
          host: remoteHostLabel
        })
      : remoteScanAvailability === 'checking'
        ? t('settings.project.members.remoteScanChecking', 'Checking {{host}} capabilities…', {
            host: remoteHostLabel
          })
        : t(
            'settings.project.members.remoteScanUnavailable',
            'Update Orca on {{host}} to scan folders',
            { host: remoteHostLabel }
          )

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="sm" variant="secondary" disabled={saving || scanning}>
          {scanning ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
          {t('settings.project.members.addMenu', 'Add')}
          <ChevronDown className="size-3 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        {isLocalHost ? (
          <DropdownMenuItem onSelect={() => onBrowseFromDisk()}>
            <FolderPlus className="size-4" />
            {t('settings.project.members.addPlainFolder', 'Add repository or folder from disk…')}
          </DropdownMenuItem>
        ) : null}
        {isLocalHost && isFolder ? (
          <DropdownMenuItem onSelect={() => onScanFolderRepositories()}>
            <RefreshCw className="size-4" />
            {t('settings.project.members.refreshFolderRepos', 'Scan folder for repositories…')}
          </DropdownMenuItem>
        ) : null}
        {isRemoteRuntimeHost && isFolder ? (
          remoteScanAvailability === 'supported' ? (
            <DropdownMenuItem onSelect={() => onScanFolderRepositories()}>
              <RefreshCw className="size-4" />
              {t('settings.project.members.refreshFolderRepos', 'Scan folder for repositories…')}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem disabled>
              <RefreshCw className="size-4" />
              <div className="flex flex-col">
                <span>
                  {t(
                    'settings.project.members.refreshFolderRepos',
                    'Scan folder for repositories…'
                  )}
                </span>
                <span className="text-2xs text-muted-foreground">{remoteDisabledDetail}</span>
              </div>
            </DropdownMenuItem>
          )
        ) : null}
        <DropdownMenuItem disabled>
          <Cloud className="size-4" />
          <div className="flex flex-col">
            <span>
              {t('settings.project.members.connectGitHubRepo', 'Connect GitHub repository…')}
            </span>
            <span className="text-2xs text-muted-foreground">
              {t(
                'settings.project.members.connectGitHubRepoSoon',
                'GitHub App · Coming with Cloud'
              )}
            </span>
          </div>
        </DropdownMenuItem>
        {availableRepos.length > 0 ? (
          <>
            {isLocalHost || (isRemoteRuntimeHost && isFolder) ? <DropdownMenuSeparator /> : null}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Link2 className="size-4" />
                {t('settings.project.members.linkExistingSubmenu', 'Link existing repository')}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-60">
                <div className="scrollbar-sleek max-h-64 overflow-y-auto">
                  {availableRepos.map((candidate) => (
                    <DropdownMenuItem
                      key={candidate.id}
                      onSelect={() => onLinkExistingRepo(candidate)}
                    >
                      {isFolderRepo(candidate) ? (
                        <Folder className="size-3.5 text-muted-foreground" />
                      ) : (
                        <GitBranch className="size-3.5 text-muted-foreground" />
                      )}
                      <span className="truncate">{candidate.displayName}</span>
                    </DropdownMenuItem>
                  ))}
                </div>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
