import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { ChevronDown, ChevronRight, GitBranch } from 'lucide-react'
import { normalizeRuntimePathForComparison } from '../../../../../shared/file-access/cross-platform-path'
import type { ProjectMember } from '../../../../../shared/project/project-types'
import { MemberBaseRefPicker } from './MemberBaseRefPicker'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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
  const projects = useAppStoreKey('projects')
  const setups = useAppStoreKey('projectHostSetups')
  const repos = useAppStoreKey('repos')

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

  const { gitMembers, anchor } = useMemo(() => {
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
  const [filter, setFilter] = useState('')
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
  const hostId = anchorRepo && getRepoExecutionHostId(anchorRepo)
  const selected = new Set(drafts.selectedGitMemberIds ?? gitMembers.map((member) => member.id))
  const included = gitMembers.filter((member) => selected.has(member.id))
  const overrideCount = included.filter((member) => drafts.memberBaseBranches?.[member.id]).length
  const count = included.length
  const showFilter = selectable && gitMembers.length > 5
  const visible = showFilter
    ? gitMembers.filter((member) =>
        member.displayName.toLowerCase().includes(filter.trim().toLowerCase())
      )
    : gitMembers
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
        <div className="space-y-1.5 border-t px-2.5 py-2">
          {showFilter && (
            <div className="flex items-center gap-2">
              <Input
                density="compact"
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t('newWorkspace.memberBaseBranches.filter', 'Filter repositories')}
              />
              <Button
                size="toolbar"
                variant="ghost"
                type="button"
                disabled={!filter.trim() || !visible.length}
                onClick={() =>
                  setComposerGitMembers(
                    activeProjectId,
                    gitMembers.filter((m) => m === anchor || visible.includes(m)).map((m) => m.id)
                  )
                }
              >
                {t('newWorkspace.memberBaseBranches.only', 'Only matching')}
              </Button>
              <Button
                size="toolbar"
                variant="ghost"
                type="button"
                disabled={count === gitMembers.length}
                onClick={() =>
                  setComposerGitMembers(
                    activeProjectId,
                    gitMembers.map((m) => m.id)
                  )
                }
              >
                {t('newWorkspace.memberBaseBranches.all', 'Select all')}
              </Button>
            </div>
          )}
          <div className="max-h-56 space-y-1.5 overflow-y-auto scrollbar-sleek">
            {!visible.length && (
              <p className="text-xs text-muted-foreground">
                {t('newWorkspace.memberBaseBranches.noRepos', 'No matching repositories')}
              </p>
            )}
            {visible.map((member) => {
              const checked = selected.has(member.id)
              const label = t(
                'newWorkspace.memberBaseBranches.memberInputAria',
                'Base branch for {{name}}',
                { name: member.displayName }
              )
              const value = drafts.memberBaseBranches?.[member.id] ?? ''
              const defaultLabel = defaultPlaceholderForMember(member, defaultPlaceholder)
              const onChange = (ref: string) =>
                setComposerMemberBaseBranch(activeProjectId, member.id, ref)
              const required = member === anchor || (checked && count === 1)
              return (
                <div key={member.id} className="flex items-center justify-between gap-2">
                  <label className="flex min-w-0 flex-1 items-center gap-2 text-xs font-medium">
                    {selectable && (
                      <Checkbox
                        aria-label={t(
                          'newWorkspace.memberBaseBranches.include',
                          'Include {{name}}',
                          {
                            name: member.displayName
                          }
                        )}
                        checked={checked}
                        disabled={required}
                        onCheckedChange={(value) => {
                          const next = new Set(selected)
                          if (value === true) {
                            next.add(member.id)
                          } else {
                            next.delete(member.id)
                          }
                          setComposerGitMembers(
                            activeProjectId,
                            gitMembers
                              .filter((entry) => next.has(entry.id))
                              .map((entry) => entry.id)
                          )
                        }}
                      />
                    )}
                    <span
                      className={checked ? 'truncate' : 'truncate text-muted-foreground'}
                      title={member.sourcePath ?? member.displayName}
                    >
                      {member.displayName}
                    </span>
                  </label>
                  {hostId && !isVm && !hostId.startsWith('ssh:') ? (
                    <MemberBaseRefPicker
                      hostId={hostId}
                      repoId={repoId}
                      memberId={member.id}
                      value={value}
                      onChange={onChange}
                      label={label}
                      defaultLabel={defaultLabel}
                      disabled={!checked}
                    />
                  ) : (
                    <Input
                      density="compact"
                      variant="code"
                      disabled={!checked}
                      spellCheck={false}
                      value={value}
                      onChange={(event) => onChange(event.target.value)}
                      placeholder={defaultLabel}
                      className="w-2/5 max-w-48"
                      aria-label={label}
                    />
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
