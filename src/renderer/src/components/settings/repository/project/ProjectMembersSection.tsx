import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import {
  createProjectMemberIndex,
  filterNewScannedRepoEntries,
  findHostRepoByPath
} from '../../../../../../shared/project/project-member-reconciliation'
import type {
  Project,
  ProjectMember,
  ProjectUpdateArgs
} from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { cn } from '@/lib/class-names'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SETTINGS_GROUP_SCROLL_ROW_LIMIT } from '../../section-layout/SettingsGroup'
import { searchKeywords } from '../../search/settings-search-keywords'
import { ProjectMembersAddMenu } from './ProjectMembersAddMenu'
import { ProjectMemberCard } from './ProjectMemberCard'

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

  const repoById = useMemo(() => new Map(repos.map((r) => [r.id, r])), [repos])
  const repoHostId = getRepoExecutionHostId(repo)
  const isLocalHost = repoHostId === LOCAL_EXECUTION_HOST_ID

  const memberIndex = useMemo(
    () => createProjectMemberIndex({ members, repoById, hostId: repoHostId }),
    [members, repoById, repoHostId]
  )

  const availableRepos = useMemo(
    () =>
      repos.filter(
        (candidate) =>
          getRepoExecutionHostId(candidate) === repoHostId &&
          !memberIndex.hasCandidate({ repoId: candidate.id, path: candidate.path })
      ),
    [repos, repoHostId, memberIndex]
  )

  if (!project || !updateProject) {
    return null
  }

  const persistMembers = (nextMembers: ProjectMember[]): Promise<boolean> => {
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
        setErrorText(errorMessage(error))
        setSaving(false)
        return false
      }
    )
  }

  const handleBrowseFromDisk = (): void => {
    setErrorText(null)
    void window.api.repos
      .pickFolder()
      .then(async (pickedPath) => {
        if (!pickedPath || memberIndex.hasPath(pickedPath)) {
          return
        }
        const probed = await window.api.projects.probeMemberPath({ path: pickedPath })
        const matchingRepo = findHostRepoByPath({
          repos,
          hostId: repoHostId,
          targetPath: probed.path
        })
        if (
          memberIndex.hasCandidate({
            repoId: matchingRepo?.id,
            path: matchingRepo?.path ?? probed.path
          })
        ) {
          return
        }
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
        setErrorText(errorMessage(error))
      })
  }

  const handleRefreshFolderRepositories = (): void => {
    setErrorText(null)
    setSaving(true)
    void window.api.projectGroups
      .scanNested({ path: repo.path })
      .then(async (scan) => {
        const candidates = filterNewScannedRepoEntries({
          entries: scan.repos,
          members,
          repos,
          repoById,
          hostId: repoHostId
        })
        const scanIndex = createProjectMemberIndex({ members, repoById, hostId: repoHostId })
        const addedMembers: ProjectMember[] = []
        for (const { entry, matchingRepo } of candidates) {
          const probed = matchingRepo
            ? null
            : await window.api.projects.probeMemberPath({ path: entry.path }).catch(() => null)
          const resolvedRepo =
            matchingRepo ??
            (probed
              ? findHostRepoByPath({ repos, hostId: repoHostId, targetPath: probed.path })
              : undefined)
          const resolvedPath = resolvedRepo?.path ?? probed?.path ?? entry.path
          if (scanIndex.hasCandidate({ repoId: resolvedRepo?.id, path: resolvedPath })) {
            continue
          }
          scanIndex.record({ repoId: resolvedRepo?.id, path: resolvedPath })
          if (entry.path !== resolvedPath) {
            scanIndex.record({ path: entry.path })
          }
          const resolvedRemote = resolvedRepo?.gitRemoteIdentity ?? probed?.gitRemoteIdentity
          addedMembers.push({
            id: `member_${Date.now()}_${addedMembers.length}`,
            displayName: resolvedRepo?.displayName ?? probed?.displayName ?? entry.displayName,
            kind: 'git',
            ...(resolvedRepo
              ? { repoId: resolvedRepo.id }
              : { sourcePath: resolvedPath, sourceHostId: repoHostId }),
            ...(resolvedRemote ? { gitRemoteIdentity: resolvedRemote } : {})
          })
        }
        if (addedMembers.length === 0) {
          toast.info(
            t('settings.project.members.refreshNoneFound', 'No new repositories found in folder')
          )
          setSaving(false)
          return
        }
        const saved = await persistMembers([...members, ...addedMembers])
        if (saved) {
          toast.success(
            t('settings.project.members.refreshAdded', 'Added {{count}} repositories from folder', {
              count: addedMembers.length,
              defaultValue_one: 'Added {{count}} repository from folder'
            })
          )
        }
      })
      .catch((error: unknown) => {
        setErrorText(readIpcErrorDetail(error) ?? String(error))
        setSaving(false)
      })
  }

  const handleLinkExistingRepo = (candidate: Repo): void => {
    if (memberIndex.hasCandidate({ repoId: candidate.id, path: candidate.path })) {
      return
    }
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
          ['auto.components.settings.repository.search.6469de5368', 'project'],
          ['settings.project.search.multiRepo', 'multi-repo'],
          ['settings.project.search.members', 'members'],
          ['settings.project.search.repositories', 'repositories'],
          ['settings.project.search.folders', 'folders']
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
            disabled={saving}
            isLocalHost={isLocalHost}
            folderProject={isFolderRepo(repo)}
            availableRepos={availableRepos}
            onBrowseFromDisk={handleBrowseFromDisk}
            onScanFolder={handleRefreshFolderRepositories}
            onLinkRepo={handleLinkExistingRepo}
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
            const linkedRepo = member.repoId ? repoById.get(member.repoId) : undefined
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
    </SearchableSetting>
  )
}
