import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { ChevronDown, ChevronRight, GitBranch } from 'lucide-react'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { ProjectMember } from '../../../../../shared/project/project-types'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import {
  clearComposerMemberBaseBranches,
  getComposerMemberBaseBranchesSnapshot,
  setComposerMemberBaseBranch,
  subscribeComposerMemberBaseBranches
} from './composer-member-base-branches-draft'
import { findUnknownComposerMemberBaseBranches } from './composer-member-base-branch-check'

type ComposerMemberBaseBranchesSectionProps = {
  projectId: string | null | undefined
  repoId: string
  executionHostId?: string | null
}

function defaultPlaceholderForMember(member: ProjectMember, defaultLabel: string): string {
  if (member.defaultBaseBranch) {
    return member.defaultRemote && !member.defaultBaseBranch.includes('/')
      ? `${member.defaultRemote}/${member.defaultBaseBranch}`
      : member.defaultBaseBranch
  }
  return member.defaultRemote ? `${member.defaultRemote}/HEAD` : defaultLabel
}

export function ComposerMemberBaseBranchesSection({
  projectId,
  repoId,
  executionHostId
}: ComposerMemberBaseBranchesSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const projects = useAppStore((state) => state.projects)
  const setups = useAppStore((state) => state.projectHostSetups)
  const repos = useAppStore((state) => state.repos)

  const resolvedProject = useMemo(() => {
    if (projectId) {
      return projects.find((entry) => entry.id === projectId) ?? null
    }
    const setup = setups.find(
      (entry) =>
        entry.repoId === repoId &&
        (!executionHostId || !entry.hostId || entry.hostId === executionHostId)
    )
    return setup ? (projects.find((entry) => entry.id === setup.projectId) ?? null) : null
  }, [projectId, repoId, executionHostId, projects, setups])

  const anchorRepo = useMemo(() => repos.find((entry) => entry.id === repoId), [repos, repoId])

  const validationHostId = useMemo(() => {
    if (executionHostId) {
      return executionHostId
    }
    const anchors = repos.filter((entry) => entry.id === repoId)
    return anchors.length === 1 ? getRepoExecutionHostId(anchors[0]) : null
  }, [executionHostId, repos, repoId])

  const gitMembers = useMemo(() => {
    if (!resolvedProject?.members) {
      return []
    }
    const folderAnchor = anchorRepo ? isFolderRepo(anchorRepo) : false
    if (!folderAnchor && resolvedProject.members.length <= 1) {
      return []
    }
    return resolvedProject.members.filter((member) => member.kind === 'git')
  }, [resolvedProject, anchorRepo])

  const activeProjectId = resolvedProject?.id ?? null
  const [expanded, setExpanded] = useState(false)
  const drafts = useSyncExternalStore(
    subscribeComposerMemberBaseBranches,
    () => getComposerMemberBaseBranchesSnapshot(activeProjectId),
    () => getComposerMemberBaseBranchesSnapshot(null)
  )
  const defaultPlaceholder = t('settings.project.members.defaultBasePlaceholder', 'Default')
  useEffect(() => () => clearComposerMemberBaseBranches(activeProjectId), [activeProjectId])

  // Debounced per-row check; clearing a field drops it from the draft and so from the check.
  const [checkResult, setCheckResult] = useState<{
    projectId: string
    hostId: string
    drafts: Readonly<Record<string, string>>
    unknownMemberIds: ReadonlySet<string>
  } | null>(null)
  useEffect(() => {
    if (!activeProjectId || !validationHostId || Object.keys(drafts).length === 0) {
      return
    }
    let stale = false
    const timer = window.setTimeout(() => {
      void findUnknownComposerMemberBaseBranches(activeProjectId, drafts, validationHostId).then(
        (unknown) => {
          if (!stale) {
            setCheckResult({
              projectId: activeProjectId,
              hostId: validationHostId,
              drafts,
              unknownMemberIds: unknown
            })
          }
        }
      )
    }, 300)
    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  }, [activeProjectId, drafts, validationHostId])

  if (!activeProjectId || gitMembers.length === 0) {
    return null
  }

  const overrideCount = gitMembers.filter((member) => Boolean(drafts[member.id]?.trim())).length

  return (
    <div className="rounded-lg border border-border/70 bg-muted/20 px-2.5 py-1.5">
      <button
        type="button"
        onClick={() => setExpanded((current) => !current)}
        className="flex w-full items-center justify-between gap-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        <span className="flex items-center gap-1.5 font-medium">
          {expanded ? (
            <ChevronDown className="size-3.5 shrink-0" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0" />
          )}
          <GitBranch className="size-3 shrink-0 opacity-75" />
          <span>
            {t('newWorkspace.memberBaseBranches.title', 'Member base branches ({{count}})', {
              count: gitMembers.length
            })}
          </span>
        </span>
        {overrideCount > 0 ? (
          <span className="text-2xs font-medium text-primary">
            {t('newWorkspace.memberBaseBranches.overrideCount', '{{count}} overridden', {
              count: overrideCount
            })}
          </span>
        ) : (
          <span className="text-2xs text-muted-foreground/80">
            {t('newWorkspace.memberBaseBranches.usingDefaults', 'Project defaults')}
          </span>
        )}
      </button>

      {expanded ? (
        <div className="mt-2 space-y-1.5 border-t border-border/60 pt-2">
          {gitMembers.map((member) => {
            const unknown =
              checkResult?.projectId === activeProjectId &&
              checkResult.hostId === validationHostId &&
              checkResult.drafts === drafts &&
              checkResult.unknownMemberIds.has(member.id)
            return (
              <div key={member.id} className="flex flex-col gap-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate text-xs font-medium text-foreground">
                    {member.displayName}
                  </span>
                  <input
                    type="text"
                    value={drafts[member.id] ?? ''}
                    onChange={(event) => {
                      setComposerMemberBaseBranch(activeProjectId, member.id, event.target.value)
                    }}
                    placeholder={defaultPlaceholderForMember(member, defaultPlaceholder)}
                    className={`h-6 w-40 shrink-0 rounded-md border bg-transparent px-2 font-mono text-2xs text-foreground placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:outline-none ${unknown ? 'border-destructive focus-visible:border-destructive focus-visible:ring-destructive' : 'border-input focus-visible:border-ring focus-visible:ring-ring'}`}
                    aria-invalid={unknown}
                    aria-label={t(
                      'newWorkspace.memberBaseBranches.memberInputAria',
                      'Base branch for {{name}}',
                      { name: member.displayName }
                    )}
                  />
                </div>
                {unknown ? (
                  <span role="alert" className="text-right text-2xs text-destructive">
                    {t(
                      'newWorkspace.memberBaseBranches.unknownBranch',
                      'No branch with this name in this repository'
                    )}
                  </span>
                ) : null}
              </div>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
