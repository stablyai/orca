import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  normalizeRuntimePathForComparison,
  normalizeRuntimePathForLocalPlatform
} from '../../../../../../shared/file-access/cross-platform-path'
import type {
  Project,
  ProjectMember,
  ProjectUpdateArgs
} from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { getCatalogPlatform } from '@/lib/agent-catalog/agent-catalog-platform'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SETTINGS_GROUP_SCROLL_ROW_LIMIT } from '../../section-layout/SettingsGroup'
import { searchKeywords } from '../../search/settings-search-keywords'
import { ProjectMemberCard } from './ProjectMemberCard'
import { ProjectMembersAddMenu } from './ProjectMembersAddMenu'
import { ScanProjectMembersDialog } from './ScanProjectMembersDialog'
import { collectHostLinkedMemberPaths } from './project-member-folder-scan'
import { useProjectMemberFolderScan } from './use-project-member-folder-scan'
import { useRemoteFolderScanAvailability } from './use-remote-folder-scan-availability'

type ProjectMembersSectionProps = {
  repo: Repo
  project?: Project | null
  updateProject?: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => Promise<unknown> | void
  forceVisible?: boolean
}

function defaultMemberForRepo(repo: Repo): ProjectMember {
  return {
    id: `member_${repo.id}`,
    displayName: repo.displayName,
    kind: isFolderRepo(repo) ? 'folder' : 'git',
    repoId: repo.id,
    sourcePath: repo.path,
    ...(repo.gitRemoteIdentity ? { gitRemoteIdentity: repo.gitRemoteIdentity } : {})
  }
}

export function ProjectMembersSection({
  repo,
  project,
  updateProject,
  forceVisible = false
}: ProjectMembersSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const repos = useAppStoreKey('repos')
  const [saving, setSaving] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)

  const members = useMemo<ProjectMember[]>(() => {
    if (project?.members && project.members.length > 0) {
      return project.members
    }
    return [defaultMemberForRepo(repo)]
  }, [project?.members, repo])

  const repoHostId = getRepoExecutionHostId(repo)
  const parsedHost = parseExecutionHostId(repoHostId)
  const isLocalHost = parsedHost?.kind === 'local'
  const remoteEnvironmentId = parsedHost?.kind === 'runtime' ? parsedHost.environmentId : null
  const isRemoteRuntimeHost = remoteEnvironmentId !== null

  const sameHostRepoById = useMemo(
    () =>
      new Map(
        repos
          .filter((candidate) => getRepoExecutionHostId(candidate) === repoHostId)
          .map((candidate) => [candidate.id, candidate])
      ),
    [repos, repoHostId]
  )

  const linkedRepoIds = useMemo(
    () =>
      new Set(
        members
          .map((member) => member.repoId)
          .filter((id): id is string => Boolean(id && (sameHostRepoById.has(id) || id === repo.id)))
      ),
    [members, sameHostRepoById, repo.id]
  )

  const linkedPaths = useMemo(
    () =>
      collectHostLinkedMemberPaths({
        members,
        sameHostRepoById,
        repoHostId,
        anchorRepo: repo
      }),
    [members, sameHostRepoById, repoHostId, repo]
  )

  const linkedPathKeys = useMemo(
    () => new Set([...linkedPaths].map((entry) => normalizeRuntimePathForComparison(entry))),
    [linkedPaths]
  )

  // Why: async saves must not persist over a membership snapshot taken before their awaits.
  const latestMembershipRef = useRef({ members, linkedPaths })
  useEffect(() => {
    latestMembershipRef.current = { members, linkedPaths }
  }, [members, linkedPaths])

  const remoteHostName = useAppStoreKeyWhen(
    remoteEnvironmentId !== null,
    'runtimeEnvironments',
    (environments) =>
      environments.find((environment) => environment.id === remoteEnvironmentId)?.name ?? null,
    null
  )
  const remoteHostLabel =
    remoteHostName ?? t('settings.project.members.remoteServerFallback', 'this server')
  const remoteScanAvailability = useRemoteFolderScanAvailability(remoteEnvironmentId)

  const availableRepos = useMemo(
    () =>
      repos.filter(
        (candidate) =>
          getRepoExecutionHostId(candidate) === repoHostId &&
          !linkedRepoIds.has(candidate.id) &&
          !linkedPathKeys.has(normalizeRuntimePathForComparison(candidate.path))
      ),
    [repos, repoHostId, linkedRepoIds, linkedPathKeys]
  )

  const persistMembers = (nextMembers: ProjectMember[]): Promise<boolean> => {
    if (!project || !updateProject) {
      return Promise.resolve(false)
    }
    setSaving(true)
    setErrorText(null)
    return Promise.resolve(updateProject(project.id, { members: nextMembers })).then(
      (result) => {
        setSaving(false)
        if (result === false) {
          setErrorText(
            t('settings.project.members.saveFailed', 'Could not save project members. Try again.')
          )
          return false
        }
        return true
      },
      (error) => {
        setErrorText(error instanceof Error ? error.message : String(error))
        setSaving(false)
        return false
      }
    )
  }

  const {
    scanning,
    pendingScan,
    selectedScanPaths,
    setSelectedScanPaths,
    closeScanDialog,
    startFolderScan,
    confirmScannedRepositories
  } = useProjectMemberFolderScan({
    repo,
    repoHostId,
    isLocalHost,
    remoteEnvironmentId,
    repos,
    linkedPaths,
    readLatestMembership: () => latestMembershipRef.current,
    persistMembers,
    setSaving,
    setErrorText
  })

  if (!project || !updateProject) {
    return null
  }

  const handleBrowseFromDisk = (): void => {
    setErrorText(null)
    void window.api.repos
      .pickFolder()
      .then(async (pickedPath) => {
        if (!pickedPath) {
          return
        }
        // Why: this route compares one picked path against local members and repos; platform-aware
        // keys stay byte-exact on Linux instead of folding NFC variants into distinct paths.
        const platform = getCatalogPlatform()
        const pickKey = (value: string): string =>
          normalizeRuntimePathForLocalPlatform(value, platform)
        if ([...linkedPaths].some((entry) => pickKey(entry) === pickKey(pickedPath))) {
          return
        }
        const probed = await window.api.projects.probeMemberPath({ path: pickedPath })
        const probedPathKey = pickKey(probed.path)
        const matchingRepo = repos.find(
          (r) => getRepoExecutionHostId(r) === repoHostId && pickKey(r.path) === probedPathKey
        )
        const resolvedRemote = matchingRepo?.gitRemoteIdentity ?? probed.gitRemoteIdentity
        const nextMember: ProjectMember = {
          id: `member_${Date.now()}`,
          displayName: matchingRepo?.displayName ?? probed.displayName,
          kind: probed.kind,
          ...(matchingRepo
            ? { repoId: matchingRepo.id }
            : { sourcePath: probed.path, sourceHostId: repoHostId }),
          ...(resolvedRemote ? { gitRemoteIdentity: resolvedRemote } : {})
        }
        const saved = await persistMembers([...members, nextMember])
        if (saved && probed.kind === 'git') {
          toast.info(
            t(
              'settings.project.members.upgradedToGit',
              'Detected a Git repository and added {{name}} as Git',
              { name: nextMember.displayName }
            )
          )
        }
      })
      .catch((error: unknown) => {
        setErrorText(error instanceof Error ? error.message : String(error))
      })
  }

  const handleLinkExistingRepo = (candidate: Repo): void => {
    const nextMember: ProjectMember = {
      id: `member_${candidate.id}`,
      displayName: candidate.displayName,
      kind: isFolderRepo(candidate) ? 'folder' : 'git',
      repoId: candidate.id,
      ...(candidate.gitRemoteIdentity ? { gitRemoteIdentity: candidate.gitRemoteIdentity } : {})
    }
    void persistMembers([...members, nextMember])
  }

  const handleRemoveMember = (memberId: string): void => {
    if (members.length <= 1) {
      return
    }
    void persistMembers(members.filter((member) => member.id !== memberId))
  }

  const sectionTitle = t('settings.project.members.title', 'Repositories & folders')
  const sectionDescription = t(
    'settings.project.members.description',
    'New workspaces include these members. Changes in linked folders are shared.'
  )

  return (
    <SearchableSetting
      title={sectionTitle}
      description={sectionDescription}
      keywords={searchKeywords(
        [
          { key: 'auto.components.settings.repository.search.6469de5368', fallback: 'project' },
          { key: 'settings.project.search.multiRepo', fallback: 'multi-repo' },
          { key: 'settings.project.search.members', fallback: 'members' },
          { key: 'settings.project.search.repositories', fallback: 'repositories' },
          { key: 'settings.project.search.folders', fallback: 'folders' }
        ],
        t
      )}
      forceVisible={forceVisible}
    >
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-0.5">
            <h3 className="text-sm font-semibold text-foreground">{sectionTitle}</h3>
            <p className="text-xs text-muted-foreground">{sectionDescription}</p>
          </div>
          <ProjectMembersAddMenu
            repo={repo}
            isLocalHost={isLocalHost}
            isRemoteRuntimeHost={isRemoteRuntimeHost}
            remoteHostLabel={remoteHostLabel}
            remoteScanAvailability={remoteScanAvailability}
            availableRepos={availableRepos}
            saving={saving}
            scanning={scanning}
            onBrowseFromDisk={handleBrowseFromDisk}
            onScanFolderRepositories={startFolderScan}
            onLinkExistingRepo={handleLinkExistingRepo}
          />
        </div>

        <div
          className={cn(
            'space-y-2.5',
            // Past five members the cards scroll under the header; the cap shows about five and a half.
            members.length > SETTINGS_GROUP_SCROLL_ROW_LIMIT &&
              'max-h-[34rem] scrollbar-sleek scrollbar-sleek-persistent overflow-y-auto overscroll-contain'
          )}
        >
          {members.map((member) => {
            const linkedRepo = member.repoId ? sameHostRepoById.get(member.repoId) : undefined
            const displayPath = member.sourcePath ?? linkedRepo?.path
            const remoteCanonicalKey =
              member.gitRemoteIdentity?.canonicalKey ??
              linkedRepo?.gitRemoteIdentity?.canonicalKey ??
              undefined
            const isAnchor = member.repoId === repo.id

            return (
              <ProjectMemberCard
                key={member.id}
                member={member}
                displayPath={displayPath}
                remoteCanonicalKey={remoteCanonicalKey}
                isAnchor={isAnchor}
                cannotRemove={isAnchor || members.length <= 1}
                saving={saving}
                onRemove={() => handleRemoveMember(member.id)}
                onUpdateDefaults={(updates) => {
                  const nextMembers = members.map((entry) =>
                    entry.id === member.id
                      ? {
                          ...entry,
                          ...(updates.defaultRemote
                            ? { defaultRemote: updates.defaultRemote }
                            : { defaultRemote: undefined }),
                          ...(updates.defaultBaseBranch
                            ? { defaultBaseBranch: updates.defaultBaseBranch }
                            : { defaultBaseBranch: undefined })
                        }
                      : entry
                  )
                  void persistMembers(nextMembers)
                }}
              />
            )
          })}
        </div>

        {errorText ? <p className="text-xs text-destructive">{errorText}</p> : null}
      </div>

      <ScanProjectMembersDialog
        open={pendingScan !== null}
        onOpenChange={(open) => {
          if (!open) {
            closeScanDialog()
          }
        }}
        scan={pendingScan?.scan ?? null}
        candidates={pendingScan?.candidates ?? []}
        alreadyLinkedCount={pendingScan?.alreadyLinkedCount ?? 0}
        selectedPaths={selectedScanPaths}
        onSelectedPathsChange={setSelectedScanPaths}
        hostLabel={isRemoteRuntimeHost ? remoteHostLabel : null}
        errorText={errorText}
        saving={saving}
        onConfirm={confirmScannedRepositories}
      />
    </SearchableSetting>
  )
}
