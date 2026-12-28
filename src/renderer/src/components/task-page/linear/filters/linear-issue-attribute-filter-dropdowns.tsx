import React, { useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { RailPageFilterButton } from '@/components/rail-page/RailPageToolbar'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  useTeamsLabels,
  useTeamsMembers,
  useTeamsStates
} from '@/lib/work-items/linear/useIssueMetadata'
import type { RowLessSource as RuntimeLinearSettings } from '@/runtime/hosts/selection/default-creation-host'
import { useTranslate } from '@/i18n/use-translate'
import {
  LINEAR_ISSUE_ATTRIBUTE_FILTER_MAX_LABEL_IDS,
  LINEAR_ISSUE_ATTRIBUTE_FILTER_MAX_STATE_IDS,
  boundLinearIssueAttributeFilter,
  canonicalizeLinearIssueAttributeFilter,
  emptyLinearIssueAttributeFilter,
  type LinearIssueAttributeFilter
} from '../../../../../../shared/linear/issue-attribute-filter'
import type { LinearTeam } from '../../../../../../shared/linear/workspace-types'
import {
  clearLinearIssueAttributeFacet,
  countLinearIssueAttributeFilters,
  linearIssueAttributeFilterPillLabels
} from './linear-issue-attribute-filter-pills'
import {
  LinearIssueFilterSectionDetail,
  LinearIssueFilterSectionMenu,
  type LinearIssueFilterSectionKey
} from './linear-issue-attribute-filter-sections'
import { useLinearProjectFilterOptions } from './use-linear-project-filter-options'
import {
  capLinearMetadataIdsAcrossGroups,
  groupLinearMetadataByName,
  isLinearMetadataTruncated,
  recordLinearMetadataTruncation,
  resolveLinearIssueAttributeFilterTeamIds,
  type LinearMetadataTruncationRecord
} from '@/lib/work-items/linear/linear-issue-attribute-filter-team-ids'

type Props = {
  enabled: boolean
  value: LinearIssueAttributeFilter
  onChange: (next: LinearIssueAttributeFilter) => void
  /** `null` or `all` means no single workspace owns the facet ids. */
  workspaceId: string | null
  primaryTeam: LinearTeam | null
  /** Selected Linear team ids (All teams / multi-select). Empty → primary fallback. */
  selectedTeamIds: readonly string[]
  availableTeams: readonly LinearTeam[]
  /** False while `availableTeams` is still the issue-scraped fallback, not the real fetch. */
  teamsSettled: boolean
  settings?: RuntimeLinearSettings
  render: (filter: React.ReactNode, pills: React.ReactNode) => React.JSX.Element
}

function ActivePill({
  label,
  value,
  partial,
  onClear
}: {
  label: string
  value: string
  partial: boolean
  onClear: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className="inline-flex h-6 items-center gap-1 rounded-full border border-border/60 bg-muted/50 pl-2 pr-1 text-[11px] text-foreground">
      <span className="text-muted-foreground">{label}:</span>
      <span className="max-w-[160px] truncate font-medium">{value}</span>
      {partial ? (
        <Tooltip>
          <TooltipTrigger asChild>
            {/* Why: a bare title attribute reaches neither keyboard nor screen reader. */}
            <button
              type="button"
              className="rounded-sm text-muted-foreground underline decoration-dotted underline-offset-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              {t(
                'auto.components.linear-issue-attribute-filter-dropdowns.partialCoverage',
                'partial'
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {t(
              'auto.components.linear-issue-attribute-filter-dropdowns.partialCoverageTitle',
              'Some teams may be left out of this filter. Open Filters for details.'
            )}
          </TooltipContent>
        </Tooltip>
      ) : null}
      <button
        type="button"
        aria-label={t(
          'auto.components.linear-issue-attribute-filter-dropdowns.removeFilter',
          'Remove {{value0}} filter',
          { value0: label }
        )}
        onClick={onClear}
        className="rounded-full p-0.5 text-muted-foreground transition hover:bg-muted hover:text-foreground"
      >
        <X className="size-3" />
      </button>
    </span>
  )
}

export default function LinearIssueAttributeFilterDropdowns({
  enabled,
  value,
  onChange,
  workspaceId,
  primaryTeam,
  selectedTeamIds,
  availableTeams,
  teamsSettled,
  settings,
  render
}: Props): React.JSX.Element {
  const t = useTranslate()
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [openSection, setOpenSection] = useState<LinearIssueFilterSectionKey | null>(null)
  // Tie truncation records to the surviving ids so pruning, clearing or workspace changes retire stale warnings.
  const [stateIdsTruncation, setStateIdsTruncation] = useState<LinearMetadataTruncationRecord>(null)
  const [labelIdsTruncation, setLabelIdsTruncation] = useState<LinearMetadataTruncationRecord>(null)
  const statusTruncated = isLinearMetadataTruncated(stateIdsTruncation, value.stateIds)
  const labelsTruncated = isLinearMetadataTruncated(labelIdsTruncation, value.labelIds)
  const activeCount = countLinearIssueAttributeFilters(value)
  const metadataNeeded =
    enabled &&
    (popoverOpen ||
      value.stateIds.length > 0 ||
      value.labelIds.length > 0 ||
      value.assignee?.kind === 'user')

  // Unresolved and all-workspace contexts cannot own facet ids; offer a workspace choice instead.
  const scopedWorkspaceId = workspaceId && workspaceId !== 'all' ? workspaceId : null

  const activeTeamIds = useMemo(() => {
    if (!metadataNeeded || !scopedWorkspaceId) {
      return [] as string[]
    }
    return resolveLinearIssueAttributeFilterTeamIds({
      selectedTeamIds,
      availableTeams,
      primaryTeamId: primaryTeam?.id ?? null
    })
  }, [metadataNeeded, scopedWorkspaceId, selectedTeamIds, availableTeams, primaryTeam?.id])

  const concreteWorkspaceId = metadataNeeded ? scopedWorkspaceId : null

  // Why: multi-team / All teams must union filter options across every selected team (#8739).
  const states = useTeamsStates(activeTeamIds, settings, concreteWorkspaceId)
  const labels = useTeamsLabels(activeTeamIds, settings, concreteWorkspaceId)
  const members = useTeamsMembers(activeTeamIds, settings, concreteWorkspaceId)

  const projects = useLinearProjectFilterOptions({
    open: popoverOpen && openSection === 'project',
    selectedIds: value.projectIds,
    sourceContext: settings?.kind === 'task-source' ? settings : null,
    workspaceId: enabled ? scopedWorkspaceId : null
  })

  // Prune only after successful nonempty metadata for the same team set; loading/errors must preserve selections.
  const pruneTeamKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (!enabled) {
      setPopoverOpen(false)
      setOpenSection(null)
      pruneTeamKeyRef.current = null
    }
  }, [enabled])
  useEffect(() => {
    if (activeTeamIds.length === 0 || !concreteWorkspaceId) {
      return
    }
    // Startup’s issue-scraped teams are incomplete; pruning before the team fetch settles would lose other teams’ restored facets.
    if (!teamsSettled) {
      return
    }
    if (states.loading || labels.loading || members.loading) {
      return
    }
    if (states.error || labels.error || members.error) {
      return
    }
    if (states.data.length === 0 && labels.data.length === 0 && members.data.length === 0) {
      return
    }
    const pruneKey = `${concreteWorkspaceId}::${activeTeamIds.join(',')}`
    if (pruneTeamKeyRef.current === pruneKey) {
      return
    }
    pruneTeamKeyRef.current = pruneKey
    const stateIds = new Set(states.data.map((s) => s.id))
    const labelIds = new Set(labels.data.map((l) => l.id))
    const memberIds = new Set(members.data.map((m) => m.id))
    const next: LinearIssueAttributeFilter = {
      ...value,
      stateIds: value.stateIds.filter((id) => stateIds.has(id)),
      labelIds: value.labelIds.filter((id) => labelIds.has(id)),
      assignee:
        value.assignee?.kind === 'user' && !memberIds.has(value.assignee.id) ? null : value.assignee
    }
    const canonicalNext = canonicalizeLinearIssueAttributeFilter(next)
    const canonicalValue = canonicalizeLinearIssueAttributeFilter(value)
    if (JSON.stringify(canonicalNext) !== JSON.stringify(canonicalValue)) {
      onChange(canonicalNext)
    }
  }, [
    activeTeamIds,
    concreteWorkspaceId,
    teamsSettled,
    states.loading,
    states.error,
    states.data,
    labels.loading,
    labels.error,
    labels.data,
    members.loading,
    members.error,
    members.data,
    value,
    onChange
  ])

  // Group per-team ids by display name so one status/label row selects every matching team id.
  const statusOptions = useMemo(
    () =>
      groupLinearMetadataByName(states.data).map((group) => ({
        key: group.key,
        primary: group.name,
        ids: group.ids
      })),
    [states.data]
  )
  const labelOptions = useMemo(
    () =>
      groupLinearMetadataByName(labels.data).map((group) => ({
        key: group.key,
        primary: group.name,
        ids: group.ids
      })),
    [labels.data]
  )
  const assigneeOptions = useMemo(
    () =>
      members.data.map((member) => ({
        key: member.id,
        primary: member.displayName || member.id
      })),
    [members.data]
  )

  const stateNamesById = useMemo(
    () => new Map(states.data.map((state) => [state.id, state.name] as const)),
    [states.data]
  )
  const labelNamesById = useMemo(
    () => new Map(labels.data.map((label) => [label.id, label.name] as const)),
    [labels.data]
  )
  const memberNamesById = useMemo(
    () =>
      new Map(members.data.map((member) => [member.id, member.displayName || member.id] as const)),
    [members.data]
  )

  const pills = linearIssueAttributeFilterPillLabels(
    {
      value,
      stateNamesById,
      memberNamesById,
      labelNamesById,
      projectNamesById: projects.namesById,
      statusOptions,
      labelOptions,
      statusTruncated,
      labelsTruncated
    },
    t
  )

  // Cap expanded ids before IPC rejects them; spread slots across rows so lexical order cannot erase a picked row.
  const applyPickedFilter = (next: LinearIssueAttributeFilter): void => {
    const bounded = boundLinearIssueAttributeFilter(
      canonicalizeLinearIssueAttributeFilter({
        ...next,
        stateIds: capLinearMetadataIdsAcrossGroups(
          statusOptions,
          next.stateIds,
          LINEAR_ISSUE_ATTRIBUTE_FILTER_MAX_STATE_IDS
        ),
        labelIds: capLinearMetadataIdsAcrossGroups(
          labelOptions,
          next.labelIds,
          LINEAR_ISSUE_ATTRIBUTE_FILTER_MAX_LABEL_IDS
        )
      })
    )
    // Record where requested and surviving ids coexist; preserve matching records when untouched facets are re-capped.
    setStateIdsTruncation(
      isLinearMetadataTruncated(stateIdsTruncation, bounded.stateIds)
        ? stateIdsTruncation
        : recordLinearMetadataTruncation(next.stateIds, bounded.stateIds)
    )
    setLabelIdsTruncation(
      isLinearMetadataTruncated(labelIdsTruncation, bounded.labelIds)
        ? labelIdsTruncation
        : recordLinearMetadataTruncation(next.labelIds, bounded.labelIds)
    )
    onChange(bounded)
  }

  if (!enabled) {
    return render(null, null)
  }

  const teamRequiredMessage = !primaryTeam
    ? t(
        'auto.components.linear-issue-attribute-filter-dropdowns.teamRequired',
        'Select a team to load status, assignees, and labels for this workspace.'
      )
    : null

  const filter = (
    <Popover
      open={popoverOpen}
      onOpenChange={(open) => {
        setPopoverOpen(open)
        if (!open) {
          setOpenSection(null)
        }
      }}
    >
      <PopoverTrigger asChild>
        <RailPageFilterButton activeCount={activeCount} />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        {!scopedWorkspaceId ? (
          <div className="space-y-2 p-3 text-xs">
            <p className="font-medium text-foreground">
              {t(
                'auto.components.linear-issue-attribute-filter-dropdowns.allWorkspacesTitle',
                'Select one workspace'
              )}
            </p>
            <p className="text-muted-foreground">
              {t(
                'auto.components.linear-issue-attribute-filter-dropdowns.allWorkspacesBody',
                'Status, assignee, and label filters use ids from a single Linear workspace. Choose one workspace to filter by those attributes.'
              )}
            </p>
          </div>
        ) : (
          <>
            {openSection ? (
              <LinearIssueFilterSectionDetail
                section={openSection}
                value={value}
                onChange={applyPickedFilter}
                statusOptions={statusOptions}
                assigneeOptions={assigneeOptions}
                labelOptions={labelOptions}
                statusLoading={states.loading}
                statusError={states.error}
                assigneeLoading={members.loading}
                assigneeError={members.error}
                labelLoading={labels.loading}
                labelError={labels.error}
                statusTruncated={statusTruncated}
                labelsTruncated={labelsTruncated}
                projects={projects}
                teamRequiredMessage={teamRequiredMessage}
                onBack={() => setOpenSection(null)}
              />
            ) : (
              <LinearIssueFilterSectionMenu
                value={value}
                statusOptions={statusOptions}
                labelOptions={labelOptions}
                statusTruncated={statusTruncated}
                labelsTruncated={labelsTruncated}
                onOpenSection={setOpenSection}
              />
            )}
            {activeCount > 0 ? (
              <div className="border-t border-border/50 p-2">
                <button
                  type="button"
                  className="w-full rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground transition hover:bg-muted/50 hover:text-foreground"
                  onClick={() => onChange(emptyLinearIssueAttributeFilter())}
                >
                  {t(
                    'auto.components.linear-issue-attribute-filter-dropdowns.clearAll',
                    'Clear all filters'
                  )}
                </button>
              </div>
            ) : null}
          </>
        )}
      </PopoverContent>
    </Popover>
  )
  const notices =
    pills.length > 0 ? (
      <div className="flex flex-wrap items-center gap-1.5">
        {pills.map((pill) => (
          <ActivePill
            key={pill.key}
            label={pill.label}
            value={pill.value}
            partial={pill.partial}
            onClear={() =>
              onChange(
                canonicalizeLinearIssueAttributeFilter(
                  clearLinearIssueAttributeFacet(value, pill.key)
                )
              )
            }
          />
        ))}
      </div>
    ) : null
  return render(filter, notices)
}
