import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { ChevronDown, ChevronRight, GitBranch } from 'lucide-react'
import { normalizeRuntimePathForComparison } from '../../../../../shared/file-access/cross-platform-path'
import type { ProjectMember } from '../../../../../shared/project/project-types'
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue
} from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import {
  clearComposerMemberBaseBranches,
  getComposerMemberDraft,
  setComposerMemberBaseBranch,
  setComposerGitMembers,
  subscribeComposerMemberBaseBranches
} from './composer-member-base-branches-draft'

type ComposerMemberBaseBranchesSectionProps = {
  projectId: string | null | undefined
  repoId: string
  executionHostId?: string | null
  isVm: boolean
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
  executionHostId,
  isVm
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

  const anchorRepo = useMemo(
    () =>
      repos.find(
        (entry) =>
          entry.id === repoId &&
          (!executionHostId || getRepoExecutionHostId(entry) === executionHostId)
      ),
    [repos, repoId, executionHostId]
  )

  const { gitMembers } = useMemo(() => {
    if (!resolvedProject?.members) {
      return { gitMembers: [], anchor: undefined }
    }
    const folderAnchor = anchorRepo ? isFolderRepo(anchorRepo) : false
    if (!folderAnchor && resolvedProject.members.length <= 1) {
      return { gitMembers: [], anchor: undefined }
    }
    const members = resolvedProject.members.filter((member) => member.kind === 'git')
    const anchorPath = anchorRepo && normalizeRuntimePathForComparison(anchorRepo.path)
    const anchor =
      members.find((member) => member.repoId === repoId) ??
      members.find(
        (member) =>
          member.sourcePath && normalizeRuntimePathForComparison(member.sourcePath) === anchorPath
      )
    return {
      gitMembers: anchor ? [anchor, ...members.filter((member) => member !== anchor)] : members,
      anchor
    }
  }, [resolvedProject, anchorRepo, repoId])

  const activeProjectId = resolvedProject?.id ?? null
  const [expanded, setExpanded] = useState(false)
  const drafts = useSyncExternalStore(
    subscribeComposerMemberBaseBranches,
    () => getComposerMemberDraft(activeProjectId),
    () => getComposerMemberDraft(null)
  )
  const defaultPlaceholder = t('settings.project.members.defaultBasePlaceholder', 'Default')
  useEffect(() => () => clearComposerMemberBaseBranches(activeProjectId), [activeProjectId])

  if (!activeProjectId || gitMembers.length === 0) {
    return null
  }

  const selectable =
    !isVm &&
    !isWebClientLocation() &&
    anchorRepo &&
    getRepoExecutionHostId(anchorRepo) === LOCAL_EXECUTION_HOST_ID &&
    gitMembers.length > 1
  const modes = selectable ? drafts.memberModes : undefined
  const selected = new Set(gitMembers.filter((m) => modes?.[m.id] !== 'exclude').map((m) => m.id))
  const included = gitMembers.filter((member) => selected.has(member.id))
  const overrideCount = included.filter((member) => drafts.memberBaseBranches?.[member.id]).length
  const count = included.length
  const developed = included.filter((m) => modes?.[m.id] !== 'reference').length
  return (
    <div className="rounded-lg border border-border bg-muted/20">
      <Button
        type="button"
        variant="ghost"
        size="toolbar"
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
        className="w-full justify-between"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {expanded ? (
            <ChevronDown className="size-3.5 shrink-0" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0" />
          )}
          <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">
            {selectable
              ? t('newWorkspace.memberBaseBranches.choose', 'Repos')
              : t('newWorkspace.memberBaseBranches.title', 'Member base branches ({{count}})', {
                  count
                })}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2 text-2xs font-normal text-muted-foreground">
          {overrideCount > 0
            ? t('newWorkspace.memberBaseBranches.overrideCount', '{{count}} overridden', {
                count: overrideCount
              })
            : !selectable
              ? t('newWorkspace.memberBaseBranches.usingDefaults', 'Project defaults')
              : null}
          {selectable && (
            <span className="rounded-full border bg-background px-2 py-0.5 tabular-nums text-foreground">
              {t('newWorkspace.memberBaseBranches.selected', '{{count}} of {{total}}', {
                count,
                total: gitMembers.length
              })}
            </span>
          )}
        </span>
      </Button>
      {expanded && (
        <div className="max-h-56 space-y-1.5 overflow-y-auto border-t px-2.5 py-2 scrollbar-sleek">
          {gitMembers.map((member) => {
            const checked = selected.has(member.id)
            const mode = modes?.[member.id] ?? 'worktree'
            const required = mode === 'worktree' && developed === 1
            return (
              <div key={member.id} className="flex items-center justify-between gap-2">
                <span
                  className={
                    checked
                      ? 'min-w-0 flex-1 truncate text-xs font-medium'
                      : 'min-w-0 flex-1 truncate text-xs text-muted-foreground'
                  }
                  title={member.sourcePath ?? member.displayName}
                >
                  {member.displayName}
                </span>
                {selectable && (
                  <Select
                    value={mode}
                    onValueChange={(value) => {
                      if (value === 'worktree' || value === 'reference' || value === 'exclude') {
                        setComposerGitMembers(activeProjectId, member.id, value)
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
                      <SelectItem value="reference" disabled={required}>
                        {t('newWorkspace.memberBaseBranches.reference', 'Reference')}
                      </SelectItem>
                      <SelectItem value="exclude" disabled={required}>
                        {t('newWorkspace.memberBaseBranches.exclude', 'Exclude')}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                )}
                <Input
                  type="text"
                  density="compact"
                  variant="code"
                  disabled={!checked}
                  spellCheck={false}
                  value={drafts.memberBaseBranches?.[member.id] ?? ''}
                  onChange={(event) =>
                    setComposerMemberBaseBranch(activeProjectId, member.id, event.target.value)
                  }
                  placeholder={defaultPlaceholderForMember(member, defaultPlaceholder)}
                  className="w-2/5 max-w-48"
                  aria-label={t(
                    'newWorkspace.memberBaseBranches.memberInputAria',
                    'Base branch for {{name}}',
                    { name: member.displayName }
                  )}
                />
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
