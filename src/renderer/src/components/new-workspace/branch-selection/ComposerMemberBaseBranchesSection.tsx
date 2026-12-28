import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronDown, ChevronRight, GitBranch, Search, X } from 'lucide-react'
import { normalizeRuntimePathForComparison } from '../../../../../shared/file-access/cross-platform-path'
import type { ProjectMember } from '../../../../../shared/project/project-types'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  getRepoExecutionHostId,
  parseRoutableExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { WORKTREE_CREATE_MEMBER_SELECTION_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { useRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/use-runtime-environment-capability'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import {
  clearComposerMemberBaseBranches,
  getComposerMemberDraft,
  setComposerMemberBaseBranch,
  setComposerGitMembers,
  subscribeComposerMemberBaseBranches
} from '@/lib/workspace/creation/composer-member-base-branches-draft'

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
  const [expanded, setExpanded] = useState(false)
  const [repoQuery, setRepoQuery] = useState('')
  const repoSearchRef = useRef<HTMLInputElement>(null)
  const drafts = useSyncExternalStore(
    subscribeComposerMemberBaseBranches,
    () => getComposerMemberDraft(activeProjectId),
    () => getComposerMemberDraft(null)
  )
  const defaultPlaceholder = t('settings.project.members.defaultBasePlaceholder', 'Default')
  useEffect(() => () => clearComposerMemberBaseBranches(activeProjectId), [activeProjectId])

  const host = anchorRepo ? parseRoutableExecutionHostId(getRepoExecutionHostId(anchorRepo)) : null
  const offersSelection = !isVm && !isWebClientLocation() && gitMembers.length > 1
  const runtimeSelectable = useRuntimeEnvironmentCapability(
    offersSelection && host?.kind === 'runtime' ? host.environmentId : null,
    WORKTREE_CREATE_MEMBER_SELECTION_RUNTIME_CAPABILITY
  )

  if (!activeProjectId || gitMembers.length === 0) {
    return null
  }

  const selectable = offersSelection && (host?.kind === 'local' || runtimeSelectable)
  const selected = new Set(drafts.selectedGitMemberIds ?? gitMembers.map((member) => member.id))
  const included = gitMembers.filter((member) => selected.has(member.id))
  const requiredMemberIds = new Set(anchor ? [anchor.id] : [])
  const canSelectAll = selectable && included.length < gitMembers.length
  const canClearAll = selectable && included.length > requiredMemberIds.size
  const overrideCount = included.filter((member) => drafts.memberBaseBranches?.[member.id]).length
  const count = included.length
  const normalizedQuery = repoQuery.trim().toLowerCase()
  const visibleMembers =
    selectable && normalizedQuery
      ? gitMembers.filter((member) => member.displayName.toLowerCase().includes(normalizedQuery))
      : gitMembers
  const searchLabel = t('newWorkspace.memberBaseBranches.search', 'Search repos')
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
          {selectable ? (
            <div className="flex items-center gap-1 pb-1">
              <div className="relative min-w-0 flex-1">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  ref={repoSearchRef}
                  type="text"
                  role="searchbox"
                  aria-label={searchLabel}
                  placeholder={searchLabel}
                  density="compact"
                  inset="leadingIcon"
                  adornment={repoQuery ? 'trailing' : 'none'}
                  value={repoQuery}
                  onChange={(event) => setRepoQuery(event.target.value)}
                />
                {repoQuery && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="absolute right-0.5 top-1/2 -translate-y-1/2"
                    aria-label={t('newWorkspace.memberBaseBranches.clearSearch', 'Clear search')}
                    onClick={() => {
                      setRepoQuery('')
                      repoSearchRef.current?.focus()
                    }}
                  >
                    <X aria-hidden="true" className="size-3.5" />
                  </Button>
                )}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={!canSelectAll}
                onClick={() =>
                  setComposerGitMembers(
                    activeProjectId,
                    gitMembers.map((member) => member.id)
                  )
                }
              >
                {t('newWorkspace.memberBaseBranches.selectAll', 'Select all')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={!canClearAll}
                onClick={() =>
                  setComposerGitMembers(
                    activeProjectId,
                    gitMembers
                      .filter((member) => requiredMemberIds.has(member.id))
                      .map((member) => member.id)
                  )
                }
              >
                {t('newWorkspace.memberBaseBranches.clearAll', 'Clear all')}
              </Button>
            </div>
          ) : null}
          {visibleMembers.length === 0 && (
            <p role="status" className="px-1 py-2 text-xs text-muted-foreground">
              {t('newWorkspace.memberBaseBranches.noMatches', 'No matching repositories')}
            </p>
          )}
          {visibleMembers.map((member) => {
            const checked = selected.has(member.id)
            const required = member === anchor
            return (
              <div key={member.id} className="flex items-center justify-between gap-2">
                <label className="flex min-w-0 flex-1 items-center gap-2 text-xs font-medium">
                  {selectable && (
                    <Checkbox
                      aria-label={t('newWorkspace.memberBaseBranches.include', 'Include {{name}}', {
                        name: member.displayName
                      })}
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
                          gitMembers.filter((entry) => next.has(entry.id)).map((entry) => entry.id)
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
