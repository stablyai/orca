import { Suspense, useMemo, useState } from 'react'
import { toast } from 'sonner'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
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
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useMountedRef } from '@/hooks/useMountedRef'
import type { AddRepoDialogHostedController } from '@/components/sidebar/project-admission/host-selection/use-add-repo-hosted-controller'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SETTINGS_GROUP_SCROLL_ROW_LIMIT } from '../../section-layout/SettingsGroup'
import { searchKeywords } from '../../search/settings-search-keywords'
import { ProjectMembersAddMenu } from './ProjectMembersAddMenu'
import { ProjectMemberCard } from './ProjectMemberCard'
import {
  finishNewProjectFromRepositories,
  linkedMemberForRepo,
  useLinkableRepositories
} from './new-project-from-repositories'

const AddRepoDialog = lazyWithRetry(
  () => import('@/components/sidebar/project-admission/dialog/AddRepoDialog')
)

type ProjectMembersSectionProps = {
  repo: Repo
  project?: Project | null
  updateProject?: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => Promise<unknown> | void
  forceVisible?: boolean
}

export function ProjectMembersSection({
  repo,
  project,
  updateProject,
  forceVisible = false
}: ProjectMembersSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const mounted = useMountedRef()
  const repos = useAppStoreKey('repos')
  const [saving, setSaving] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [createDialog, setCreateDialog] = useState<AddRepoDialogHostedController | null>(null)

  const members = useMemo<ProjectMember[]>(() => {
    if (project?.members && project.members.length > 0) {
      return project.members
    }
    return [linkedMemberForRepo(repo, repo.path)]
  }, [project?.members, repo])

  const repoById = useMemo(() => new Map(repos.map((r) => [r.id, r])), [repos])

  const linkedRepoIds = useMemo(
    () => new Set(members.map((m) => m.repoId).filter((id): id is string => Boolean(id))),
    [members]
  )

  const repoHostId = getRepoExecutionHostId(repo)
  const isLocalHost = repoHostId === LOCAL_EXECUTION_HOST_ID
  const hostRepos = useMemo(
    () => repos.filter((candidate) => getRepoExecutionHostId(candidate) === repoHostId),
    [repos, repoHostId]
  )
  const hostRepoByPath = useMemo(
    () => new Map(hostRepos.map((r) => [normalizeRuntimePathForComparison(r.path), r])),
    [hostRepos]
  )

  const linkedPaths = useMemo(
    () =>
      new Set(
        [
          ...hostRepos.filter((r) => linkedRepoIds.has(r.id)).map((r) => r.path),
          // Imported members keep their own path, which outlives the registered repository.
          ...members
            .filter((m) => !m.sourceHostId || m.sourceHostId === repoHostId)
            .flatMap((m) => m.sourcePath ?? [])
        ].map(normalizeRuntimePathForComparison)
      ),
    [hostRepos, linkedRepoIds, members, repoHostId]
  )

  const availableRepos = useMemo(
    () =>
      hostRepos.filter(
        (candidate) =>
          !linkedRepoIds.has(candidate.id) &&
          !linkedPaths.has(normalizeRuntimePathForComparison(candidate.path))
      ),
    [hostRepos, linkedRepoIds, linkedPaths]
  )

  const gitMembers = useLinkableRepositories(repo, members, hostRepos, hostRepoByPath)
  const openCreateDialog = () => {
    const existingRepoIds = new Set(hostRepos.map((candidate) => candidate.id))
    const onProjectAdded = (repoId: string): Promise<void> => {
      setSaving(true)
      return finishNewProjectFromRepositories(
        repoId,
        repoHostId,
        existingRepoIds,
        gitMembers,
        () => mounted.current
      ).finally(() => setSaving(false))
    }
    setCreateDialog({
      open: true,
      entryRequest: { id: 1, kind: 'create', hostId: repoHostId },
      linkedRepositoryNames: gitMembers.map((member) => member.displayName).join(', '),
      onOpenChange: () => setCreateDialog(null),
      onProjectAdded,
      folderHandoff: { onPendingChange: () => {}, onProjectAdded }
    })
  }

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
        if (!pickedPath || linkedPaths.has(normalizeRuntimePathForComparison(pickedPath))) {
          return
        }
        const probed = await window.api.projects.probeMemberPath({ path: pickedPath })
        const matchingRepo = hostRepoByPath.get(normalizeRuntimePathForComparison(probed.path))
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
        const discovered = scan.repos.filter(
          (entry) => !linkedPaths.has(normalizeRuntimePathForComparison(entry.path))
        )
        if (discovered.length === 0) {
          toast.info(
            t('settings.project.members.refreshNoneFound', 'No new repositories found in folder')
          )
          setSaving(false)
          return
        }
        const addedMembers: ProjectMember[] = []
        for (const entry of discovered) {
          const matchingRepo = hostRepoByPath.get(normalizeRuntimePathForComparison(entry.path))
          const probed = matchingRepo
            ? null
            : await window.api.projects.probeMemberPath({ path: entry.path }).catch(() => null)
          const resolvedRemote = matchingRepo?.gitRemoteIdentity ?? probed?.gitRemoteIdentity
          addedMembers.push({
            id: `member_${Date.now()}_${addedMembers.length}`,
            displayName: matchingRepo?.displayName ?? probed?.displayName ?? entry.displayName,
            kind: 'git',
            ...(matchingRepo
              ? { repoId: matchingRepo.id }
              : { sourcePath: entry.path, sourceHostId: repoHostId }),
            ...(resolvedRemote ? { gitRemoteIdentity: resolvedRemote } : {})
          })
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
    void persistMembers([...members, linkedMemberForRepo(candidate)])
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
            onCreateProject={gitMembers.length ? openCreateDialog : undefined}
          />
        </div>
        {createDialog && (
          <Suspense fallback={null}>
            <AddRepoDialog hosted={createDialog} />
          </Suspense>
        )}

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
