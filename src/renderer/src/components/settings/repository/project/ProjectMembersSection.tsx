import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { getRepoExecutionHostId, parseExecutionHostId } from '#shared/execution-host/execution-host'
import {
  normalizeRuntimePathForComparison,
  normalizeRuntimePathForLocalPlatform
} from '#shared/file-access/cross-platform-path'
import type { Project, ProjectMember, ProjectUpdateArgs } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { errorMessage } from '#shared/errors/error-message'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { getCatalogPlatform } from '@/lib/agent-catalog/agent-catalog-platform'
import { useAppStore } from '@/store/index'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SETTINGS_GROUP_SCROLL_ROW_LIMIT } from '../../section-layout/SettingsGroup'
import { getProjectMembersSearchEntry } from './project-configuration-search-entries'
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

function membersOf(project: Project | null | undefined, repo: Repo): ProjectMember[] {
  return project?.members?.length ? project.members : [defaultMemberForRepo(repo)]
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
  const repos = useAppStoreKey('repos')
  const [pendingOperations, setPendingOperations] = useState(0)
  const saving = pendingOperations > 0
  const [saveError, setSaveError] = useState<{ text: string; memberId?: string } | null>(null)

  const members = useMemo(() => membersOf(project, repo), [project, repo])

  const repoHostId = getRepoExecutionHostId(repo)
  const parsedHost = parseExecutionHostId(repoHostId)
  const isLocalHost = parsedHost?.kind === 'local'
  const remoteEnvironmentId = parsedHost?.kind === 'runtime' ? parsedHost.environmentId : null
  const isRemoteRuntimeHost = remoteEnvironmentId !== null

  const hostRepos = useMemo(
    () => repos.filter((candidate) => getRepoExecutionHostId(candidate) === repoHostId),
    [repos, repoHostId]
  )

  const sameHostRepoById = useMemo(
    () => new Map(hostRepos.map((candidate) => [candidate.id, candidate])),
    [hostRepos]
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

  const beginOperation = (): (() => void) => {
    setPendingOperations((count) => count + 1)
    return () => setPendingOperations((count) => count - 1)
  }

  const persistMembers = (
    change: (current: ProjectMember[]) => ProjectMember[],
    memberId?: string
  ): Promise<boolean> => {
    if (!project || !updateProject) {
      return Promise.resolve(false)
    }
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
    addMembers,
    beginOperation,
    setErrorText: (text) => setSaveError(text ? { text } : null)
  })

  if (!project || !updateProject) {
    return null
  }

  const handleBrowseFromDisk = (): void => {
    setSaveError(null)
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

  const handleLinkExistingRepo = (candidate: Repo): void => {
    const nextMember: ProjectMember = {
      id: `member_${candidate.id}`,
      displayName: candidate.displayName,
      kind: isFolderRepo(candidate) ? 'folder' : 'git',
      repoId: candidate.id,
      ...(candidate.gitRemoteIdentity ? { gitRemoteIdentity: candidate.gitRemoteIdentity } : {})
    }
    setSaveError(null)
    void addMembers([nextMember])
  }

  const handleRemoveMember = (memberId: string): void => {
    if (members.length <= 1) {
      return
    }
    setSaveError(null)
    void persistMembers((current) => current.filter((member) => member.id !== memberId))
  }

  const searchEntry = getProjectMembersSearchEntry(t)
  const { title: sectionTitle, description: sectionDescription } = searchEntry

  return (
    <SearchableSetting {...searchEntry} forceVisible={forceVisible}>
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
        errorText={saveError?.text ?? null}
        saving={saving}
        onConfirm={confirmScannedRepositories}
      />
    </SearchableSetting>
  )
}
