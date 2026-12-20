import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react'
import { ChevronDown, ChevronRight, GitBranch } from 'lucide-react'
import { normalizeRuntimePathForComparison } from '../../../../../shared/file-access/cross-platform-path'
import type { ProjectMember } from '../../../../../shared/project/project-types'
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
  setComposerMemberDraft,
  setComposerGitMembers,
  subscribeComposerMemberBaseBranches
} from './composer-member-base-branches-draft'
import { MemberBaseBranchPicker } from './MemberBaseBranchPicker'
import {
  readMemberPreferences,
  reconcileMemberDraft,
  saveMemberPreferences
} from './composer-member-preferences'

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
  const drafts = useSyncExternalStore(
    subscribeComposerMemberBaseBranches,
    () => getComposerMemberDraft(activeProjectId),
    () => getComposerMemberDraft(null)
  )
  const expanded = drafts.expanded ?? false
  const defaultPlaceholder = t('settings.project.members.defaultBasePlaceholder', 'Default')
  const local =
    !isVm &&
    !isWebClientLocation() &&
    !!anchorRepo &&
    getRepoExecutionHostId(anchorRepo) === LOCAL_EXECUTION_HOST_ID
  const singleGitProject =
    !!anchorRepo && !isFolderRepo(anchorRepo) && resolvedProject?.members?.length === 1
  const selectable = local && gitMembers.some((member) => member !== anchor)
  const key =
    local && activeProjectId && gitMembers.length
      ? JSON.stringify(['orca.workspaceMembers.v1', activeProjectId, repoId])
      : null
  const emptyDraft = drafts === getComposerMemberDraft(null)

  useLayoutEffect(
    () => () => clearComposerMemberBaseBranches(activeProjectId),
    [activeProjectId, key]
  )
  useLayoutEffect(() => {
    if (!key || !activeProjectId) {
      return
    }
    const memberIds = gitMembers.map((member) => member.id)
    if (emptyDraft) {
      const saved = readMemberPreferences(
        key,
        memberIds,
        anchor?.id,
        singleGitProject ? 'native' : 'all'
      )
      if (saved.selectedGitMemberIds) {
        setComposerMemberDraft(activeProjectId, saved)
      }
    } else if (getComposerMemberDraft(activeProjectId) === drafts) {
      const current = reconcileMemberDraft(drafts, memberIds, anchor?.id)
      if (current !== drafts) {
        setComposerMemberDraft(activeProjectId, {
          ...current,
          expanded: expanded || current.selectedGitMemberIds?.length === 0
        })
        return
      }
      saveMemberPreferences(key, { ...current, expanded })
    }
  }, [activeProjectId, anchor, drafts, emptyDraft, expanded, gitMembers, key, singleGitProject])

  if (!activeProjectId || gitMembers.length === 0 || (singleGitProject && (!local || emptyDraft))) {
    return null
  }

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
        onClick={() => setComposerMemberDraft(activeProjectId, { ...drafts, expanded: !expanded })}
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
        <div className="border-t">
          {selectable && (
            <div className="flex flex-wrap items-center gap-1 border-b px-2 py-1.5">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={count === gitMembers.length}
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
                size="xs"
                variant="ghost"
                disabled={count === (anchor ? 1 : 0)}
                onClick={() => setComposerGitMembers(activeProjectId, anchor ? [anchor.id] : [])}
              >
                {t('newWorkspace.memberBaseBranches.clearAll', 'Deselect all')}
              </Button>
            </div>
          )}
          {count === 0 && (
            <p role="status" className="px-2.5 pt-2 text-xs text-muted-foreground">
              {t('newWorkspace.memberBaseBranches.required', 'Select at least one repository.')}
            </p>
          )}
          <div className="max-h-64 space-y-1.5 overflow-y-auto px-2.5 py-2 scrollbar-sleek">
            {gitMembers.map((member) => {
              const checked = selected.has(member.id)
              const label = t(
                'newWorkspace.memberBaseBranches.memberInputAria',
                'Base branch for {{name}}',
                { name: member.displayName }
              )
              const value = drafts.memberBaseBranches?.[member.id] ?? ''
              const placeholder = defaultPlaceholderForMember(member, defaultPlaceholder)
              const setBase = (next: string): void =>
                setComposerMemberBaseBranch(activeProjectId, member.id, next)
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
                        disabled={member === anchor}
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
                  {local ? (
                    <MemberBaseBranchPicker
                      repoId={repoId}
                      memberId={member.id}
                      label={label}
                      value={value}
                      placeholder={placeholder}
                      disabled={!checked}
                      onChange={setBase}
                    />
                  ) : (
                    <Input
                      type="text"
                      density="compact"
                      variant="code"
                      spellCheck={false}
                      value={value}
                      onChange={(event) => setBase(event.target.value)}
                      placeholder={placeholder}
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
