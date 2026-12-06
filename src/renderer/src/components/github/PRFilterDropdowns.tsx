import React, { useEffect, useMemo, useRef, useState } from 'react'
import { RailPageFilterButton } from '@/components/rail-page/RailPageToolbar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  useRepoLabelsBySlug,
  useRepoIssueTypesBySlug,
  useRepoAssigneesBySlug
} from '@/lib/work-items/github/useGitHubSlugMetadata'
import type { PickerOption } from '@/components/github/PRFilterPickers'
import { getReviewer } from '@/components/github/pr-filter-pills'
import {
  SectionDetail,
  SectionMenu,
  type PRFilterChange,
  type SectionKey
} from '@/components/github/PRFilterSections'
import { PRFilterValueMenu } from '@/components/github/PRFilterValueMenu'
import type { GitHubAssignableUser } from '../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { TaskViewPresetId } from '../../../../shared/ui-chrome/ui-chrome-types'
import type { ParsedTaskQuery } from '../../../../shared/work-items/task-query'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

type Props = {
  parsed: ParsedTaskQuery
  defaultFilters: ParsedTaskQuery
  activeCount: number
  presets?: React.ReactNode
  kind: 'prs' | 'issues'
  authorLogins: string[]
  // Scope metadata to the first selected repo; one popover cannot enumerate every repo’s labels and users.
  primarySlug: GitHubOwnerRepo | null
  /** Host that owns the repo the primary slug came from. */
  ownerTarget?: RuntimeClientTarget | null
  onChange: (change: PRFilterChange) => void
  onSetDefaultPreset?: (preset: TaskViewPresetId) => void
}

export type { PRFilterChange } from '@/components/github/PRFilterSections'

function currentUserLabel(t: Translate = translate): string {
  return t('auto.components.github.PRFilterDropdowns.currentUser', 'Current user')
}

function userOptions(users: GitHubAssignableUser[]): PickerOption[] {
  return users.map((u) => ({ key: u.login, primary: u.login, secondary: u.name ?? undefined }))
}

const DRILL_IN_FOCUSABLE_SELECTOR =
  'button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])'

function cycleDrillInFocus(container: HTMLElement | null, reverse: boolean): void {
  if (!container) {
    return
  }
  const focusables = Array.from(
    container.querySelectorAll<HTMLElement>(DRILL_IN_FOCUSABLE_SELECTOR)
  ).filter((el) => el.offsetParent !== null)
  if (focusables.length === 0) {
    return
  }
  const activeIndex = focusables.findIndex(
    (el) => el === document.activeElement || el.contains(document.activeElement)
  )
  const nextIndex =
    activeIndex === -1
      ? reverse
        ? focusables.length - 1
        : 0
      : (activeIndex + (reverse ? -1 : 1) + focusables.length) % focusables.length
  focusables[nextIndex]?.focus()
}

export default function PRFilterDropdowns({
  parsed,
  defaultFilters,
  activeCount,
  presets,
  kind,
  authorLogins,
  primarySlug,
  ownerTarget,
  onChange,
  onSetDefaultPreset
}: Props): React.JSX.Element {
  const [openSection, setOpenSection] = useState<SectionKey | null>(null)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const drillInRef = useRef<HTMLDivElement>(null)
  // Each author pick reloads the list, so keep the authors visible at open as candidates.
  const [authorLoginsAtOpen, setAuthorLoginsAtOpen] = useState<string[]>([])

  useEffect(() => {
    if (kind !== 'prs' || !popoverOpen || openSection === null) {
      return
    }
    const frame = requestAnimationFrame(() => {
      drillInRef.current
        ?.querySelector<HTMLInputElement>('[cmdk-input]:not(:disabled)')
        ?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [kind, popoverOpen, openSection])
  const owner = primarySlug?.owner ?? null
  const repo = primarySlug?.repo ?? null
  const hasPrimarySlug = popoverOpen && owner !== null && repo !== null
  const labelsState = useRepoLabelsBySlug(
    popoverOpen ? owner : null,
    popoverOpen ? repo : null,
    ownerTarget,
    primarySlug?.host
  )
  const typesState = useRepoIssueTypesBySlug(
    popoverOpen && kind === 'issues' ? owner : null,
    popoverOpen && kind === 'issues' ? repo : null,
    ownerTarget,
    primarySlug?.host
  )
  const assigneesState = useRepoAssigneesBySlug(
    popoverOpen ? owner : null,
    popoverOpen ? repo : null,
    undefined,
    ownerTarget,
    primarySlug?.host
  )

  // Offer @me because GitHub resolves it server-side to the authenticated user.
  const userOpts = useMemo<PickerOption[]>(() => {
    const meOption: PickerOption = {
      key: '@me',
      primary: '@me',
      secondary: currentUserLabel()
    }
    return [meOption, ...userOptions(hasPrimarySlug ? assigneesState.data : [])]
  }, [assigneesState.data, hasPrimarySlug])
  const authorOpts = useMemo<PickerOption[]>(() => {
    const options = new Map<string, PickerOption>()
    options.set('@me', {
      key: '@me',
      primary: '@me',
      secondary: currentUserLabel()
    })
    // Use visible authors because assignable-user metadata excludes outside contributors.
    for (const login of [...authorLoginsAtOpen, ...authorLogins]) {
      options.set(login.toLowerCase(), { key: login, primary: login })
    }
    // Key options by the query's casing so the picker's selection matches them.
    for (const author of parsed.authors) {
      const lower = author.toLowerCase()
      options.set(lower, { ...(options.get(lower) ?? { primary: author }), key: author })
    }
    return [...options.values()]
  }, [authorLoginsAtOpen, authorLogins, parsed.authors])
  const labelOpts = useMemo<PickerOption[]>(
    () => (hasPrimarySlug ? labelsState.data.map((name) => ({ key: name, primary: name })) : []),
    [hasPrimarySlug, labelsState.data]
  )

  const typeOpts = useMemo<PickerOption[]>(() => {
    if (!hasPrimarySlug) {
      return []
    }
    // Key by the query's casing so a hand-typed `type:bug` shows its option as selected.
    const active = parsed.issueType
    return typesState.data.map((name) => ({
      key: active && name.toLowerCase() === active.toLowerCase() ? active : name,
      primary: name
    }))
  }, [hasPrimarySlug, typesState.data, parsed.issueType])

  const reviewerActive = parsed.reviewRequested ?? parsed.reviewedBy ?? null
  const reviewerKind: 'requested' | 'reviewed-by' = parsed.reviewedBy ? 'reviewed-by' : 'requested'
  const [reviewerModeOverride, setReviewerModeOverride] = useState<
    'requested' | 'reviewed-by' | null
  >(null)
  const reviewerMode = reviewerModeOverride ?? reviewerKind

  const handleSelect = (change: PRFilterChange): void => {
    onChange(change)
    setOpenSection(null)
  }

  const handleOpenChange = (next: boolean): void => {
    setPopoverOpen(next)
    if (next) {
      setAuthorLoginsAtOpen(authorLogins)
    } else {
      setOpenSection(null)
    }
  }

  const handlePickSection = (s: SectionKey): void => {
    // Reset reviewer mode to the parsed query on each menu visit.
    if (s === 'reviewer') {
      setReviewerModeOverride(null)
    }
    setOpenSection(s)
  }

  const clearAll =
    activeCount > 0
      ? () => {
          onChange({
            authors: defaultFilters.authors,
            assignee: defaultFilters.assignee,
            issueType: defaultFilters.issueType,
            reviewer: getReviewer(defaultFilters),
            labels: defaultFilters.labels,
            state: defaultFilters.state ?? 'all',
            draft: defaultFilters.draft
          })
          setReviewerModeOverride(null)
          setPopoverOpen(false)
        }
      : null

  const sectionDetail =
    openSection !== null ? (
      <SectionDetail
        section={openSection}
        parsed={parsed}
        authorOpts={authorOpts}
        userOpts={userOpts}
        labelOpts={labelOpts}
        labelsLoading={hasPrimarySlug && labelsState.loading}
        labelsError={hasPrimarySlug ? labelsState.error : null}
        typeOpts={typeOpts}
        typesLoading={hasPrimarySlug && typesState.loading}
        typesError={hasPrimarySlug ? typesState.error : null}
        usersLoading={hasPrimarySlug && assigneesState.loading}
        usersError={hasPrimarySlug ? assigneesState.error : null}
        reviewerMode={reviewerMode}
        setReviewerMode={setReviewerModeOverride}
        onBack={() => setOpenSection(null)}
        onSelect={handleSelect}
      />
    ) : null

  if (kind === 'prs') {
    return (
      <DropdownMenu open={popoverOpen} onOpenChange={handleOpenChange}>
        <DropdownMenuTrigger asChild>
          <RailPageFilterButton activeCount={activeCount} />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          density="comfortable"
          variant={openSection ? 'picker' : 'default'}
          className="w-[300px] max-w-(--radix-dropdown-menu-content-available-width)"
        >
          {openSection === null ? (
            <PRFilterValueMenu
              parsed={parsed}
              reviewerActive={reviewerActive}
              reviewerKind={reviewerKind}
              onChange={onChange}
              onPick={handlePickSection}
              onClearAll={clearAll}
              onSetDefaultPreset={onSetDefaultPreset}
            />
          ) : (
            <div
              ref={drillInRef}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  return
                }
                if (event.key === 'Tab') {
                  // Radix DropdownMenu calls preventDefault() on Tab; manage drill-in focus order directly.
                  event.preventDefault()
                  event.stopPropagation()
                  cycleDrillInFocus(drillInRef.current, event.shiftKey)
                  return
                }
                // Keep Command search typing and arrow navigation out of Radix menu typeahead.
                event.stopPropagation()
              }}
            >
              {sectionDetail}
            </div>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  return (
    <Popover open={popoverOpen} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <RailPageFilterButton activeCount={activeCount} />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 max-w-(--radix-popover-content-available-width)">
        {openSection === null ? (
          <>
            {presets}
            <SectionMenu
              parsed={parsed}
              kind={kind}
              reviewerActive={reviewerActive}
              reviewerKind={reviewerKind}
              onPick={handlePickSection}
              onClearAll={clearAll}
            />
          </>
        ) : (
          sectionDetail
        )}
      </PopoverContent>
    </Popover>
  )
}
