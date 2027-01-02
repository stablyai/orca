import { useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react'
import { ChevronRight, GitBranch } from 'lucide-react'
import { normalizeRuntimePathForComparison } from '../../../../../shared/file-access/cross-platform-path'
import type { ProjectMember } from '../../../../../shared/project/project-types'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapse } from '@/components/ui/collapse'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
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
import { findUnknownComposerMemberBaseBranches } from './composer-member-base-branch-check'
import {
  getComposerMemberDraft,
  offeredGitMembers,
  setComposerMemberBaseBranch,
  setComposerGitMembers,
  subscribeComposerMemberBaseBranches
} from '@/lib/workspace/creation/composer-member-base-branches-draft'

type ComposerMemberBaseBranchesSectionProps = {
  /** The start page's draft scope; null in the dialog. */
  form: string | null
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
  form,
  projectId,
  repoId,
  executionHostId,
  isVm
}: ComposerMemberBaseBranchesSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const errorIdPrefix = useId()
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
    const members = offeredGitMembers(
      resolvedProject.members,
      Boolean(anchorRepo && isFolderRepo(anchorRepo))
    )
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
    () => getComposerMemberDraft(form, activeProjectId),
    () => getComposerMemberDraft(form, null)
  )
  const validationHostId = useMemo(() => {
    if (executionHostId) {
      return executionHostId
    }
    const anchors = repos.filter((entry) => entry.id === repoId)
    return anchors.length === 1 ? getRepoExecutionHostId(anchors[0]) : null
  }, [executionHostId, repos, repoId])
  const overrides = drafts.memberBaseBranches
  // Debounced per-row check; clearing a field drops it from the draft and so from the check.
  const [checkResult, setCheckResult] = useState<{
    projectId: string
    hostId: string
    overrides: Readonly<Record<string, string>>
    unknownMemberIds: ReadonlySet<string>
  } | null>(null)
  useEffect(() => {
    if (!activeProjectId || !validationHostId || !overrides) {
      return
    }
    let stale = false
    const timer = window.setTimeout(() => {
      void findUnknownComposerMemberBaseBranches(activeProjectId, overrides, validationHostId).then(
        (unknown) => {
          if (!stale) {
            setCheckResult({
              projectId: activeProjectId,
              hostId: validationHostId,
              overrides,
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
  }, [activeProjectId, overrides, validationHostId])

  const defaultPlaceholder = t('settings.project.members.defaultBasePlaceholder', 'Default')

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
  const overrideCount = included.filter((member) => drafts.memberBaseBranches?.[member.id]).length
  const count = included.length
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
          <ChevronRight
            className={cn(
              'size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
              expanded && 'rotate-90'
            )}
          />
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
      <Collapse open={expanded}>
        <div className="max-h-56 space-y-1.5 overflow-y-auto border-t px-2.5 py-2 scrollbar-sleek">
          {gitMembers.map((member, index) => {
            const checked = selected.has(member.id)
            const required = member === anchor || (checked && count === 1)
            const unknown =
              checked &&
              checkResult?.projectId === activeProjectId &&
              checkResult.hostId === validationHostId &&
              checkResult.overrides === overrides &&
              checkResult.unknownMemberIds.has(member.id)
            const errorId = `${errorIdPrefix}-${index}`
            return (
              <div key={member.id} className="flex flex-col gap-0.5">
                <div className="flex items-center justify-between gap-2">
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
                            form,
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
                  <Input
                    type="text"
                    density="compact"
                    variant="code"
                    disabled={!checked}
                    spellCheck={false}
                    value={drafts.memberBaseBranches?.[member.id] ?? ''}
                    onChange={(event) =>
                      setComposerMemberBaseBranch(
                        form,
                        activeProjectId,
                        member.id,
                        event.target.value
                      )
                    }
                    placeholder={defaultPlaceholderForMember(member, defaultPlaceholder)}
                    className="w-2/5 max-w-48"
                    aria-invalid={unknown}
                    aria-describedby={unknown ? errorId : undefined}
                    aria-label={t(
                      'newWorkspace.memberBaseBranches.memberInputAria',
                      'Base branch for {{name}}',
                      { name: member.displayName }
                    )}
                  />
                </div>
                {unknown ? (
                  <span id={errorId} role="alert" className="text-right text-2xs text-destructive">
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
      </Collapse>
    </div>
  )
}
