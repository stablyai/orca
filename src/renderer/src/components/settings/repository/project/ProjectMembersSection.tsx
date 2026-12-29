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
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { useAppStore } from '@/store/index'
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

function membersOf(project: Project | null | undefined, repo: Repo): ProjectMember[] {
  return project?.members?.length ? project.members : [linkedMemberForRepo(repo, repo.path)]
}

function memberPathsOnHost(member: ProjectMember, hostRepos: Repo[], hostId: string): string[] {
  const repoPath = hostRepos.find((candidate) => candidate.id === member.repoId)?.path
  // Imported members keep their own path, which outlives the registered repository.
  const ownPath =
    !member.sourceHostId || member.sourceHostId === hostId ? member.sourcePath : undefined
  return [repoPath, ownPath].flatMap((path) =>
    path ? [normalizeRuntimePathForComparison(path)] : []
  )
}

function membersNotYetLinked(
  current: ProjectMember[],
  candidates: ProjectMember[],
  hostRepos: Repo[],
  hostId: string
): ProjectMember[] {
  const repoIds = new Set(current.map((member) => member.repoId))
  const paths = new Set(current.flatMap((member) => memberPathsOnHost(member, hostRepos, hostId)))
  return candidates.filter((candidate) => {
    const candidatePaths = memberPathsOnHost(candidate, hostRepos, hostId)
    if (
      (candidate.repoId && repoIds.has(candidate.repoId)) ||
      candidatePaths.some((path) => paths.has(path))
    ) {
      return false
    }
    repoIds.add(candidate.repoId)
    candidatePaths.forEach((path) => paths.add(path))
    return true
  })
}

// Fields stay usable during a save, so the next save waits and starts from what this one stored.
const pendingWrites = new Map<string, Promise<void>>()

export function ProjectMembersSection({
  repo,
  project,
  updateProject,
  forceVisible = false
}: ProjectMembersSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const mounted = useMountedRef()
  const repos = useAppStoreKey('repos')
  const [pendingOperations, setPendingOperations] = useState(0)
  const saving = pendingOperations > 0
  const [createDialog, setCreateDialog] = useState<AddRepoDialogHostedController | null>(null)
  const [saveError, setSaveError] = useState<{ text: string; memberId?: string } | null>(null)

  const members = useMemo(() => membersOf(project, repo), [project, repo])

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
    () => new Set(members.flatMap((member) => memberPathsOnHost(member, hostRepos, repoHostId))),
    [hostRepos, members, repoHostId]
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

  if (!project || !updateProject) {
    return null
  }

  const beginOperation = (): (() => void) => {
    setPendingOperations((count) => count + 1)
    return () => setPendingOperations((count) => count - 1)
  }

  const openCreateDialog = () => {
    const existingRepoIds = new Set(hostRepos.map((candidate) => candidate.id))
    const onProjectAdded = (repoId: string): Promise<void> => {
      const endOperation = beginOperation()
      return finishNewProjectFromRepositories(
        repoId,
        repoHostId,
        existingRepoIds,
        gitMembers,
        () => mounted.current
      ).finally(endOperation)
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

  const persistMembers = (
    change: (current: ProjectMember[]) => ProjectMember[],
    memberId?: string
  ): Promise<boolean> => {
    const endOperation = beginOperation()
    return runKeyedSerializedOperation(pendingWrites, project.id, async () => {
      const latest = useAppStore.getState().projects.find((entry) => entry.id === project.id)
      const current = membersOf(latest, repo)
      const next = change(current)
      return next === current ? undefined : updateProject(project.id, { members: next })
    })
      .then(
        (result) => {
          if (result === false) {
            setSaveError({
              text: t(
                'settings.project.members.saveFailed',
                'Could not save project members. Try again.'
              ),
              memberId
            })
            return false
          }
          // A card's next save carries its refused text too; any other failure stays visible.
          setSaveError((current) => (memberId && current?.memberId === memberId ? null : current))
          return true
        },
        (error) => {
          setSaveError({ text: errorMessage(error), memberId })
          return false
        }
      )
      .finally(endOperation)
  }

  /** Resolves to the number of members stored, or null when the save failed. */
  const addMembers = async (candidates: ProjectMember[]): Promise<number | null> => {
    let addedCount = 0
    const saved = await persistMembers((current) => {
      const added = membersNotYetLinked(current, candidates, hostRepos, repoHostId)
      addedCount = added.length
      return addedCount > 0 ? [...current, ...added] : current
    })
    return saved ? addedCount : null
  }

  const handleBrowseFromDisk = (): void => {
    setSaveError(null)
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
        const addedCount = await addMembers([nextMember])
        if (addedCount && probed.kind === 'git') {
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
        setSaveError({ text: errorMessage(error) })
      })
  }

  const handleRefreshFolderRepositories = (): void => {
    setSaveError(null)
    const endOperation = beginOperation()
    void window.api.projectGroups
      .scanNested({ path: repo.path })
      .then(async (scan) => {
        const discovered = scan.repos.filter(
          (entry) => !linkedPaths.has(normalizeRuntimePathForComparison(entry.path))
        )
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
        const addedCount = await addMembers(addedMembers)
        if (addedCount === 0) {
          toast.info(
            t('settings.project.members.refreshNoneFound', 'No new repositories found in folder')
          )
        } else if (addedCount !== null) {
          toast.success(
            t('settings.project.members.refreshAdded', 'Added {{count}} repositories from folder', {
              count: addedCount,
              defaultValue_one: 'Added {{count}} repository from folder'
            })
          )
        }
      })
      .catch((error: unknown) => {
        setSaveError({ text: readIpcErrorDetail(error) ?? String(error) })
      })
      .finally(endOperation)
  }

  const handleLinkExistingRepo = (candidate: Repo): void => {
    setSaveError(null)
    void addMembers([linkedMemberForRepo(candidate)])
  }

  const handleRemoveMember = (memberId: string): void => {
    if (members.length <= 1) {
      return
    }
    setSaveError(null)
    void persistMembers((current) => current.filter((member) => member.id !== memberId))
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
            const remoteIdentity =
              member.gitRemoteIdentity ?? linkedRepo?.gitRemoteIdentity ?? undefined
            const isAnchor = member.repoId === repo.id

            return (
              <ProjectMemberCard
                key={member.id}
                member={member}
                displayPath={displayPath}
                remoteIdentity={remoteIdentity}
                isAnchor={isAnchor}
                cannotRemove={isAnchor || members.length <= 1}
                saving={saving}
                onRemove={() => handleRemoveMember(member.id)}
                onUpdateDefaults={(updates) => {
                  setSaveError(null)
                  return persistMembers(
                    (current) =>
                      current.map((entry) =>
                        entry.id === member.id ? { ...entry, ...updates } : entry
                      ),
                    member.id
                  )
                }}
              />
            )
          })}
        </div>

        {saveError ? <p className="text-xs text-destructive">{saveError.text}</p> : null}
      </div>
    </SearchableSetting>
  )
}
