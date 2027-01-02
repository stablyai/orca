import { useMemo, useState, useSyncExternalStore } from 'react'
import { ChevronRight, GitBranch } from 'lucide-react'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import type { ProjectMember } from '#shared/project/project-types'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapse } from '@/components/ui/collapse'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  getRepoExecutionHostId,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { WORKTREE_CREATE_MEMBER_SELECTION_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { useRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/use-runtime-environment-capability'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import {
  getComposerMemberDraft,
  offeredGitMembers,
  setComposerMemberBaseBranch,
  setComposerGitMembers,
  subscribeComposerMemberBaseBranches
} from '@/lib/workspace/creation/composer-member-base-branches-draft'
import { MemberAutoSelectButton, type ComposerMemberTaskContext } from './MemberAutoSelectButton'

type ComposerMemberBaseBranchesSectionProps = {
  /** The start page's draft scope; null in the dialog. */
  form: string | null
  projectId: string | null | undefined
  repoId: string
  executionHostId?: ExecutionHostId | null
  isVm: boolean
  detectedAgentIds?: Set<TuiAgent> | null
  disabledTuiAgents?: readonly TuiAgent[]
  taskContext?: ComposerMemberTaskContext
}

function defaultPlaceholderForMember(member: ProjectMember, defaultLabel: string): string {
  if (member.defaultBaseBranch) {
    return member.defaultRemote && !member.defaultBaseBranch.includes('/')
      ? `${member.defaultRemote}/${member.defaultBaseBranch}`
      : member.defaultBaseBranch
  }
  return member.defaultRemote ? `${member.defaultRemote}/HEAD` : defaultLabel
}

function MemberBaseBranchList({
  form,
  activeProjectId,
  gitMembers,
  anchor,
  selectable,
  selected,
  count,
  memberBaseBranches,
  defaultPlaceholder,
  suggestionReason,
  onManualSelectionChange
}: {
  form: string | null
  activeProjectId: string
  gitMembers: readonly ProjectMember[]
  anchor: ProjectMember | undefined
  selectable: boolean
  selected: ReadonlySet<string>
  count: number
  memberBaseBranches: Readonly<Record<string, string>> | undefined
  defaultPlaceholder: string
  suggestionReason: string | null
  onManualSelectionChange: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="max-h-56 space-y-1.5 overflow-y-auto border-t px-2.5 py-2 scrollbar-sleek">
      {selectable && (suggestionReason || count < gitMembers.length) && (
        <div className="flex items-center justify-between gap-2 pb-1 text-2xs text-muted-foreground">
          <span className="truncate">{suggestionReason}</span>
          {count < gitMembers.length && (
            <Button
              type="button"
              variant="link-quiet-muted"
              size="inlineText"
              onClick={() => {
                onManualSelectionChange()
                setComposerGitMembers(
                  form,
                  activeProjectId,
                  gitMembers.map((entry) => entry.id)
                )
              }}
            >
              {t('newWorkspace.memberBaseBranches.selectAll', 'Select all')}
            </Button>
          )}
        </div>
      )}
      {gitMembers.map((member) => {
        const checked = selected.has(member.id)
        const required = member === anchor || (checked && count === 1)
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
                    onManualSelectionChange()
                    setComposerGitMembers(
                      form,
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
              value={memberBaseBranches?.[member.id] ?? ''}
              onChange={(event) =>
                setComposerMemberBaseBranch(form, activeProjectId, member.id, event.target.value)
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
  )
}

export function ComposerMemberBaseBranchesSection({
  form,
  projectId,
  repoId,
  executionHostId,
  isVm,
  detectedAgentIds,
  disabledTuiAgents,
  taskContext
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
  const [suggestionReason, setSuggestionReason] = useState<string | null>(null)
  const [selectionRevision, setSelectionRevision] = useState(0)
  const drafts = useSyncExternalStore(
    subscribeComposerMemberBaseBranches,
    () => getComposerMemberDraft(form, activeProjectId),
    () => getComposerMemberDraft(form, null)
  )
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
      <div className="flex items-center justify-between gap-1">
        <Button
          type="button"
          variant="ghost"
          size="toolbar"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
          className="min-w-0 flex-1 justify-between"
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
        {selectable && (
          <MemberAutoSelectButton
            form={form}
            projectId={activeProjectId}
            anchorId={anchor?.id}
            gitMembers={gitMembers}
            anchorRepo={anchorRepo}
            executionHostId={executionHostId}
            detectedAgentIds={detectedAgentIds}
            disabledTuiAgents={disabledTuiAgents}
            taskContext={taskContext}
            selectionRevision={selectionRevision}
            onSelected={(ids, reason) => {
              setComposerGitMembers(form, activeProjectId, ids)
              setSuggestionReason(reason)
              setExpanded(true)
            }}
          />
        )}
      </div>
      <Collapse open={expanded}>
        <MemberBaseBranchList
          form={form}
          activeProjectId={activeProjectId}
          gitMembers={gitMembers}
          anchor={anchor}
          selectable={selectable}
          selected={selected}
          count={count}
          memberBaseBranches={drafts.memberBaseBranches}
          defaultPlaceholder={defaultPlaceholder}
          suggestionReason={suggestionReason}
          onManualSelectionChange={() => {
            setSuggestionReason(null)
            setSelectionRevision((current) => current + 1)
          }}
        />
      </Collapse>
    </div>
  )
}
