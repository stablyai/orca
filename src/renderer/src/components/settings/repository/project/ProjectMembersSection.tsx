import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  Cloud,
  Folder,
  FolderPlus,
  GitBranch,
  Link2,
  Plus,
  RefreshCw
} from 'lucide-react'
import { toast } from 'sonner'
import {
  getCurrentLocalPlatform,
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import type {
  Project,
  ProjectMember,
  ProjectUpdateArgs
} from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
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
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SETTINGS_GROUP_SCROLL_ROW_LIMIT } from '../../section-layout/SettingsGroup'
import { searchKeywords } from '../../search/settings-search-keywords'
import { ProjectMemberCard } from './ProjectMemberCard'
import {
  buildBrowsedMember,
  buildHostScopedRepoMap,
  buildLinkedMemberState,
  buildLinkedRepoMember,
  buildRefreshedMembers,
  defaultMemberForRepo,
  isMemberPathLinked,
  isSnapshotPathLinked,
  selectUnlinkedScanEntries,
  withUpdatedMemberDefaults,
  type ProjectMemberSnapshot,
  type RefreshCandidate
} from './project-member-path-matching'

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
  const repos = useAppStoreKey('repos')
  const [saving, setSaving] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const savingRef = useRef(false)

  const projectId = project?.id ?? null
  const projectMembers = project?.members
  const members = useMemo<ProjectMember[]>(
    () =>
      projectMembers && projectMembers.length > 0 ? projectMembers : [defaultMemberForRepo(repo)],
    [projectMembers, repo]
  )
  const repoHostId = getRepoExecutionHostId(repo)
  const isLocalHost = repoHostId === LOCAL_EXECUTION_HOST_ID
  // Keep remote hosts platform-agnostic so client macOS NFC folding cannot collapse Linux paths.
  const targetPlatform = isLocalHost
    ? (window.api?.platform?.get().platform ?? getCurrentLocalPlatform() ?? undefined)
    : undefined

  const repoById = useMemo(() => buildHostScopedRepoMap(repos, repoHostId), [repos, repoHostId])
  const { linkedRepoIds, linkedPaths } = useMemo(
    () => buildLinkedMemberState(members, repos, repoHostId, targetPlatform),
    [members, repos, repoHostId, targetPlatform]
  )

  const snapshot = useMemo<ProjectMemberSnapshot>(
    () => ({ projectId, members, repos, repoHostId, targetPlatform }),
    [projectId, members, repos, repoHostId, targetPlatform]
  )
  const latestRef = useRef(snapshot)
  useEffect(() => {
    latestRef.current = snapshot
  }, [snapshot])

  const availableRepos = useMemo(
    () =>
      repos.filter(
        (candidate) =>
          getRepoExecutionHostId(candidate) === repoHostId &&
          !linkedRepoIds.has(candidate.id) &&
          !isMemberPathLinked(linkedPaths, candidate.path, targetPlatform)
      ),
    [repos, repoHostId, linkedRepoIds, linkedPaths, targetPlatform]
  )

  if (!project || !updateProject) {
    return null
  }

  const saveMembers = async (projectId: string, nextMembers: ProjectMember[]): Promise<boolean> => {
    const result = await updateProject(projectId, { members: nextMembers })
    if (result === false) {
      setErrorText(
        t('settings.project.members.saveFailed', 'Could not save project members. Try again.')
      )
      return false
    }
    return true
  }

  const runMemberMutation = (ownerProjectId: string, task: () => Promise<void>): void => {
    if (savingRef.current) {
      return
    }
    savingRef.current = true
    setSaving(true)
    setErrorText(null)
    void task()
      .catch((error: unknown) => {
        if (latestRef.current.projectId === ownerProjectId) {
          setErrorText(error instanceof Error ? error.message : String(error))
        }
      })
      .finally(() => {
        savingRef.current = false
        setSaving(false)
      })
  }

  const handleBrowseFromDisk = (): void => {
    const activeProjectId = project.id
    runMemberMutation(activeProjectId, async () => {
      const pickedPath = await window.api.repos.pickFolder()
      const beforeProbe = latestRef.current
      if (
        !pickedPath ||
        beforeProbe.projectId !== activeProjectId ||
        isSnapshotPathLinked(beforeProbe, pickedPath)
      ) {
        return
      }
      const probed = await window.api.projects.probeMemberPath({ path: pickedPath })
      const latest = latestRef.current
      if (latest.projectId !== activeProjectId) {
        return
      }
      const nextMember = buildBrowsedMember(latest, pickedPath, probed)
      if (!nextMember) {
        return
      }
      const saved = await saveMembers(activeProjectId, [...latest.members, nextMember])
      if (saved && probed.kind === 'git' && latestRef.current.projectId === activeProjectId) {
        toast.info(
          t(
            'settings.project.members.upgradedToGit',
            'Detected a Git repository and added {{name}} as Git',
            { name: nextMember.displayName }
          )
        )
      }
    })
  }

  const handleRefreshFolderRepositories = (): void => {
    const activeProjectId = project.id
    const scanPath = repo.path
    const notifyNoneFound = (): void => {
      toast.info(
        t('settings.project.members.refreshNoneFound', 'No new repositories found in folder')
      )
    }
    runMemberMutation(activeProjectId, async () => {
      const scan = await window.api.projectGroups.scanNested({ path: scanPath })
      const afterScan = latestRef.current
      if (afterScan.projectId !== activeProjectId) {
        return
      }
      const selected = selectUnlinkedScanEntries(afterScan, scan.repos)
      if (selected.length === 0) {
        notifyNoneFound()
        return
      }
      const candidates: RefreshCandidate<(typeof selected)[number]['entry']>[] = []
      for (const { entry, matchingRepo } of selected) {
        if (latestRef.current.projectId !== activeProjectId) {
          return
        }
        const probed = matchingRepo
          ? null
          : await window.api.projects.probeMemberPath({ path: entry.path }).catch(() => null)
        candidates.push({ entry, matchingRepo, probed })
      }
      const latest = latestRef.current
      if (latest.projectId !== activeProjectId) {
        return
      }
      const addedMembers = buildRefreshedMembers(latest, candidates)
      if (addedMembers.length === 0) {
        notifyNoneFound()
        return
      }
      const saved = await saveMembers(activeProjectId, [...latest.members, ...addedMembers])
      if (saved && latestRef.current.projectId === activeProjectId) {
        toast.success(
          t('settings.project.members.refreshAdded', 'Added {{count}} repositories from folder', {
            count: addedMembers.length,
            defaultValue_one: 'Added {{count}} repository from folder'
          })
        )
      }
    })
  }

  const handleLinkExistingRepo = (candidate: Repo): void => {
    const activeProjectId = project.id
    runMemberMutation(activeProjectId, async () => {
      const latest = latestRef.current
      if (latest.projectId !== activeProjectId) {
        return
      }
      const nextMember = buildLinkedRepoMember(latest, candidate)
      if (nextMember) {
        await saveMembers(activeProjectId, [...latest.members, nextMember])
      }
    })
  }

  const handleRemoveMember = (memberId: string): void => {
    const activeProjectId = project.id
    runMemberMutation(activeProjectId, async () => {
      const latest = latestRef.current
      if (latest.projectId !== activeProjectId || latest.members.length <= 1) {
        return
      }
      await saveMembers(
        activeProjectId,
        latest.members.filter((member) => member.id !== memberId)
      )
    })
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
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="sm" variant="secondary" disabled={saving}>
                <Plus className="size-3.5" />
                {t('settings.project.members.addMenu', 'Add')}
                <ChevronDown className="size-3 opacity-70" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              {isLocalHost ? (
                <DropdownMenuItem onSelect={() => handleBrowseFromDisk()}>
                  <FolderPlus className="size-4" />
                  {t(
                    'settings.project.members.addPlainFolder',
                    'Add repository or folder from disk…'
                  )}
                </DropdownMenuItem>
              ) : null}
              {isLocalHost && isFolderRepo(repo) ? (
                <DropdownMenuItem onSelect={() => handleRefreshFolderRepositories()}>
                  <RefreshCw className="size-4" />
                  {t(
                    'settings.project.members.refreshFolderRepos',
                    'Scan folder for repositories…'
                  )}
                </DropdownMenuItem>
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
                  {isLocalHost ? <DropdownMenuSeparator /> : null}
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                      <Link2 className="size-4" />
                      {t(
                        'settings.project.members.linkExistingSubmenu',
                        'Link existing repository'
                      )}
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="w-60">
                      <div className="scrollbar-sleek max-h-64 overflow-y-auto">
                        {availableRepos.map((candidate) => (
                          <DropdownMenuItem
                            key={candidate.id}
                            onSelect={() => handleLinkExistingRepo(candidate)}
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
            const isAnchor = member.repoId === repo.id
            return (
              <ProjectMemberCard
                key={member.id}
                member={member}
                displayPath={member.sourcePath ?? linkedRepo?.path}
                remoteCanonicalKey={
                  member.gitRemoteIdentity?.canonicalKey ??
                  linkedRepo?.gitRemoteIdentity?.canonicalKey ??
                  undefined
                }
                isAnchor={isAnchor}
                cannotRemove={isAnchor || members.length <= 1}
                saving={saving}
                onRemove={() => handleRemoveMember(member.id)}
                onUpdateDefaults={(updates) => {
                  const activeProjectId = project.id
                  runMemberMutation(activeProjectId, async () => {
                    const latest = latestRef.current
                    if (latest.projectId === activeProjectId) {
                      await saveMembers(
                        activeProjectId,
                        withUpdatedMemberDefaults(latest.members, member.id, updates)
                      )
                    }
                  })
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
