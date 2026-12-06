import React, { useEffect, useMemo, useRef, useState } from 'react'
import { CircleDot, Hand, SignalHigh, Tag, UserRound, X } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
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
  type LinearIssueFilterSectionKey
} from './linear-issue-attribute-filter-sections'
import { LinearFilterPartialPills } from './linear-issue-attribute-filter-partial-pills'
import {
  capLinearMetadataIdsAcrossGroups,
  groupLinearMetadataByName,
  isLinearMetadataTruncated,
  recordLinearMetadataTruncation,
  resolveLinearIssueAttributeFilterTeamIds,
  type LinearMetadataTruncationRecord
} from './linear-issue-attribute-filter-team-ids'

type Props = {
  enabled: boolean
  value: LinearIssueAttributeFilter
  onChange: (next: LinearIssueAttributeFilter) => void
  workspaceId: string | null
  primaryTeam: LinearTeam | null
  selectedTeamIds: readonly string[]
  availableTeams: readonly LinearTeam[]
  teamsSettled: boolean
  settings?: RuntimeLinearSettings
  render: (filter: React.ReactNode, pills: React.ReactNode) => React.JSX.Element
}

const FILTER_CHIP_ACTIVE_STYLE: React.CSSProperties = {
  backgroundColor: 'color-mix(in srgb, var(--primary) 12%, var(--editor-surface))',
  borderColor: 'color-mix(in srgb, var(--primary) 42%, var(--border))',
  color: 'var(--foreground)'
}

const FILTER_CHIP_CLASS =
  'inline-flex h-7 max-w-[170px] shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-transparent px-2 text-xs font-medium text-muted-foreground transition hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'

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
  const viewer = useAppStore((s) => s.linearStatus.viewer)
  const [openChip, setOpenChip] = useState<LinearIssueFilterSectionKey | null>(null)
  const [stateIdsTruncation, setStateIdsTruncation] = useState<LinearMetadataTruncationRecord>(null)
  const [labelIdsTruncation, setLabelIdsTruncation] = useState<LinearMetadataTruncationRecord>(null)
  const activeOpenChip = enabled ? openChip : null
  const statusTruncated = isLinearMetadataTruncated(stateIdsTruncation, value.stateIds)
  const labelsTruncated = isLinearMetadataTruncated(labelIdsTruncation, value.labelIds)
  const activeCount = countLinearIssueAttributeFilters(value)
  const scopedWorkspaceId = workspaceId && workspaceId !== 'all' ? workspaceId : null
  const statesNeeded = enabled && (activeOpenChip === 'status' || value.stateIds.length > 0)
  const labelsNeeded = enabled && (activeOpenChip === 'labels' || value.labelIds.length > 0)
  const membersNeeded =
    enabled &&
    (activeOpenChip === 'assignee' ||
      Boolean(viewer && scopedWorkspaceId) ||
      value.assignee?.kind === 'user')

  const activeTeamIds = useMemo(() => {
    if (!scopedWorkspaceId) {
      return [] as string[]
    }
    return resolveLinearIssueAttributeFilterTeamIds({
      selectedTeamIds,
      availableTeams,
      primaryTeamId: primaryTeam?.id ?? null
    })
  }, [scopedWorkspaceId, selectedTeamIds, availableTeams, primaryTeam?.id])

  const states = useTeamsStates(
    statesNeeded ? activeTeamIds : [],
    settings,
    statesNeeded ? scopedWorkspaceId : null
  )
  const labels = useTeamsLabels(
    labelsNeeded ? activeTeamIds : [],
    settings,
    labelsNeeded ? scopedWorkspaceId : null
  )
  const members = useTeamsMembers(
    membersNeeded ? activeTeamIds : [],
    settings,
    membersNeeded ? scopedWorkspaceId : null
  )

  const viewerMember = useMemo(() => {
    if (!viewer || members.data.length === 0) {
      return null
    }
    const viewerEmail = viewer.email?.trim().toLowerCase()
    const viewerName = viewer.displayName.trim().toLowerCase()
    if (viewerEmail) {
      const byEmail = members.data.find((m) => m.email?.trim().toLowerCase() === viewerEmail)
      if (byEmail) {
        return byEmail
      }
    }
    return members.data.find((m) => m.displayName.trim().toLowerCase() === viewerName) ?? null
  }, [members.data, viewer])

  const pruneTeamKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (!enabled || activeTeamIds.length === 0 || !scopedWorkspaceId || !teamsSettled) {
      return
    }
    const statesReady = statesNeeded && !states.loading && !states.error && states.data.length > 0
    const labelsReady = labelsNeeded && !labels.loading && !labels.error
    const membersReady =
      membersNeeded && !members.loading && !members.error && members.data.length > 0
    if (!statesReady && !labelsReady && !membersReady) {
      return
    }
    const pruneKey = `${scopedWorkspaceId}::${activeTeamIds.join(',')}::${statesReady ? 's' : ''}${labelsReady ? 'l' : ''}${membersReady ? 'm' : ''}`
    if (pruneTeamKeyRef.current === pruneKey) {
      return
    }
    pruneTeamKeyRef.current = pruneKey
    const stateIds = statesReady ? new Set(states.data.map((s) => s.id)) : null
    const labelIds = labelsReady ? new Set(labels.data.map((l) => l.id)) : null
    const memberIds = membersReady ? new Set(members.data.map((m) => m.id)) : null
    const next: LinearIssueAttributeFilter = {
      ...value,
      stateIds: stateIds ? value.stateIds.filter((id) => stateIds.has(id)) : value.stateIds,
      labelIds: labelIds ? value.labelIds.filter((id) => labelIds.has(id)) : value.labelIds,
      assignee:
        memberIds && value.assignee?.kind === 'user' && !memberIds.has(value.assignee.id)
          ? null
          : value.assignee
    }
    const canonicalNext = canonicalizeLinearIssueAttributeFilter(next)
    const canonicalValue = canonicalizeLinearIssueAttributeFilter(value)
    if (JSON.stringify(canonicalNext) !== JSON.stringify(canonicalValue)) {
      onChange(canonicalNext)
    }
  }, [
    enabled,
    activeTeamIds,
    scopedWorkspaceId,
    teamsSettled,
    statesNeeded,
    labelsNeeded,
    membersNeeded,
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

  const statusOptions = useMemo(
    () =>
      groupLinearMetadataByName(states.data).map((g) => ({
        key: g.key,
        primary: g.name,
        ids: g.ids
      })),
    [states.data]
  )
  const labelOptions = useMemo(
    () =>
      groupLinearMetadataByName(labels.data).map((g) => ({
        key: g.key,
        primary: g.name,
        ids: g.ids
      })),
    [labels.data]
  )
  const assigneeOptions = useMemo(
    () => members.data.map((m) => ({ key: m.id, primary: m.displayName || m.id })),
    [members.data]
  )
  const stateNamesById = useMemo(
    () => new Map(states.data.map((s) => [s.id, s.name] as const)),
    [states.data]
  )
  const labelNamesById = useMemo(
    () => new Map(labels.data.map((l) => [l.id, l.name] as const)),
    [labels.data]
  )
  const memberNamesById = useMemo(
    () => new Map(members.data.map((m) => [m.id, m.displayName || m.id] as const)),
    [members.data]
  )

  const pills = linearIssueAttributeFilterPillLabels(
    {
      value,
      stateNamesById,
      memberNamesById,
      labelNamesById,
      statusOptions,
      labelOptions,
      statusTruncated,
      labelsTruncated
    },
    t
  )
  const pillByKey = useMemo(() => new Map(pills.map((p) => [p.key, p] as const)), [pills])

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

  const isMyIssuesActive =
    viewerMember !== null &&
    value.assignee?.kind === 'user' &&
    value.assignee.id === viewerMember.id

  const renderFacetChip = (
    key: LinearIssueFilterSectionKey,
    defaultLabel: string,
    Icon: React.ComponentType<{ className?: string }>,
    requiresWorkspace: boolean
  ): React.JSX.Element => {
    const pill = pillByKey.get(key)
    const active = key === 'assignee' ? Boolean(pill && !isMyIssuesActive) : Boolean(pill)
    const chipLabel = active && pill ? pill.value : defaultLabel

    return (
      <Popover
        key={key}
        open={activeOpenChip === key}
        onOpenChange={(open) => setOpenChip(open ? key : null)}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn(FILTER_CHIP_CLASS, active && 'text-foreground')}
            style={active ? FILTER_CHIP_ACTIVE_STYLE : undefined}
          >
            <Icon className="size-3.5 shrink-0 opacity-80" />
            <span className="truncate">{chipLabel}</span>
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-72">
          {requiresWorkspace && !scopedWorkspaceId ? (
            <div className="space-y-1.5 p-3 text-xs">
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
            <LinearIssueFilterSectionDetail
              section={key}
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
              teamRequiredMessage={teamRequiredMessage}
              onBack={() => setOpenChip(null)}
            />
          )}
        </PopoverContent>
      </Popover>
    )
  }

  const filter = (
    <div className="flex flex-wrap items-center gap-1.5">
      {viewerMember ? (
        <button
          type="button"
          onClick={() =>
            applyPickedFilter({
              ...value,
              assignee: isMyIssuesActive ? null : { kind: 'user', id: viewerMember.id }
            })
          }
          aria-pressed={isMyIssuesActive}
          className={cn(FILTER_CHIP_CLASS, isMyIssuesActive && 'text-foreground')}
          style={isMyIssuesActive ? FILTER_CHIP_ACTIVE_STYLE : undefined}
        >
          <Hand className="size-3.5 shrink-0 opacity-80" />
          <span>{t('auto.components.TaskPage.linearMyIssues', 'My issues')}</span>
        </button>
      ) : null}
      {renderFacetChip(
        'status',
        t('auto.components.TaskPage.154b0fa623', 'Status'),
        CircleDot,
        true
      )}
      {renderFacetChip(
        'priority',
        t('auto.components.TaskPage.linearFilterPriority', 'Priority'),
        SignalHigh,
        false
      )}
      {renderFacetChip(
        'assignee',
        t('auto.components.TaskPage.d2a876ca53', 'Assignee'),
        UserRound,
        true
      )}
      {renderFacetChip('labels', t('auto.components.TaskPage.d0ca4aa1d0', 'Labels'), Tag, true)}
      {activeCount > 0 ? (
        <button
          type="button"
          onClick={() => onChange(emptyLinearIssueAttributeFilter())}
          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <X className="size-3" />
          <span>{t('common.clear', 'Clear')}</span>
        </button>
      ) : null}
    </div>
  )

  const partialPills = pills.filter((pill) => pill.partial)
  const notices =
    partialPills.length > 0 ? (
      <LinearFilterPartialPills
        pills={partialPills}
        onClearFacet={(key) =>
          onChange(
            canonicalizeLinearIssueAttributeFilter(clearLinearIssueAttributeFacet(value, key))
          )
        }
      />
    ) : null

  return render(filter, notices)
}
