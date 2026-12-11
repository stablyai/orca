import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { ChevronDown, ChevronRight, GitBranch } from 'lucide-react'
import type { ProjectMember } from '../../../../../shared/project/project-types'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import {
  clearComposerMemberBaseBranches,
  EMPTY_MEMBER_MODES,
  getComposerMemberBaseBranchesSnapshot,
  getComposerMemberModes,
  setComposerMemberBaseBranch,
  setComposerMemberMode,
  subscribeComposerMemberBaseBranches
} from './composer-member-base-branches-draft'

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
  const modes = useSyncExternalStore(
    subscribeComposerMemberBaseBranches,
    () => getComposerMemberModes(activeProjectId) ?? EMPTY_MEMBER_MODES,
    () => EMPTY_MEMBER_MODES
  )
  const defaultPlaceholder = t('settings.project.members.defaultBasePlaceholder', 'Default')
  useEffect(() => () => clearComposerMemberBaseBranches(activeProjectId), [activeProjectId])

  if (!activeProjectId || gitMembers.length === 0) {
    return null
  }

  const worktreeCount = gitMembers.filter(({ id }) => !modes[id] || modes[id] === 'worktree').length
  const overrideCount = gitMembers.filter(({ id }) => Boolean(drafts[id]?.trim())).length

  return (
    <div className="rounded-lg border border-border/70 bg-muted/20 px-2.5 py-1.5">
      <button
        type="button"
        aria-expanded={expanded}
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
            {t('newWorkspace.memberBaseBranches.title', 'Repositories ({{count}})', {
              count: gitMembers.length
            })}
          </span>
        </span>
        <span className="text-2xs text-muted-foreground">
          {worktreeCount < gitMembers.length
            ? t('newWorkspace.memberBaseBranches.developmentCount', '{{count}} to develop', {
                count: worktreeCount
              })
            : overrideCount > 0
              ? t('newWorkspace.memberBaseBranches.overrideCount', '{{count}} overridden', {
                  count: overrideCount
                })
              : t('newWorkspace.memberBaseBranches.usingDefaults', 'Project defaults')}
        </span>
      </button>

      {expanded ? (
        <div className="scrollbar-sleek mt-2 max-h-56 space-y-1.5 overflow-y-auto border-t border-border/60 pt-2">
          {gitMembers.map((member) => (
            <div key={member.id} className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate text-xs font-medium text-foreground">
                {member.displayName}
              </span>
              <Select
                value={modes[member.id] ?? 'worktree'}
                onValueChange={(value) => {
                  if (value === 'worktree' || value === 'reference' || value === 'exclude') {
                    setComposerMemberMode(activeProjectId, member.id, value)
                  }
                }}
              >
                <SelectTrigger
                  size="xs"
                  className="w-28 shrink-0"
                  aria-label={t('newWorkspace.memberBaseBranches.modeFor', 'Use {{name}} as', {
                    name: member.displayName
                  })}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="worktree">
                    {t('newWorkspace.memberBaseBranches.develop', 'Develop')}
                  </SelectItem>
                  <SelectItem value="reference">
                    {t('newWorkspace.memberBaseBranches.reference', 'Reference')}
                  </SelectItem>
                  <SelectItem value="exclude">
                    {t('newWorkspace.memberBaseBranches.exclude', 'Exclude')}
                  </SelectItem>
                </SelectContent>
              </Select>
              <input
                type="text"
                disabled={modes[member.id] === 'exclude'}
                value={drafts[member.id] ?? ''}
                onChange={(event) => {
                  setComposerMemberBaseBranch(activeProjectId, member.id, event.target.value)
                }}
                placeholder={defaultPlaceholderForMember(member, defaultPlaceholder)}
                className="h-6 w-28 shrink-0 rounded-md border border-input bg-transparent px-2 font-mono text-2xs text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
                aria-label={t(
                  'newWorkspace.memberBaseBranches.memberInputAria',
                  'Base branch for {{name}}',
                  { name: member.displayName }
                )}
              />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}
