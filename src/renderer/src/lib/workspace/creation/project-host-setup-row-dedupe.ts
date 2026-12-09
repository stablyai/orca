import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../../shared/file-access/cross-platform-path'
import type { ExecutionHostRegistryEntry } from '../../../../../shared/execution-host/execution-host-registry-entry'
import { isHostLocalProjectId } from '../../../../../shared/project/host-setup/project-host-setup-projection'
import {
  getProjectCheckoutKey,
  getProjectSetupExecutionSurface,
  resolveProjectGroupingMode,
  type ProjectGroupingSettings
} from '../../../../../shared/project/grouping/project-grouping-settings'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import type {
  ProjectHostSetupSelection,
  ReadyProjectHostSetupOption
} from './project-host-setup-options'

export type SelectedProjectHostSetup = { projectHostSetupId: string; hostId: ExecutionHostId }

type ReadySetupRowMeta = {
  surface: string
  separate: boolean
  combinedKey?: string
}

type DedupeReadySetupRowsInput = {
  options: readonly ReadyProjectHostSetupOption[]
  setups: readonly ProjectHostSetup[]
  hostById: ReadonlyMap<ExecutionHostId, ExecutionHostRegistryEntry>
  getRowKey: (option: ReadyProjectHostSetupOption) => string
  selected?: SelectedProjectHostSetup | null
  groupingSettings?: ProjectGroupingSettings
}

export function isSeparateProjectSetup(
  setup: ProjectHostSetup,
  groupingSettings: ProjectGroupingSettings | undefined
): boolean {
  if (!groupingSettings || setup.kind === 'folder' || isHostLocalProjectId(setup.projectId)) {
    return false
  }
  return resolveProjectGroupingMode(setup, groupingSettings) === 'separate'
}

/** Filters to the selected checkout's group, collapses to one row per host/checkout, then aliases merged routes. */
export function dedupeReadySetupRows({
  options,
  setups,
  hostById,
  getRowKey,
  selected,
  groupingSettings
}: DedupeReadySetupRowsInput): {
  options: ReadyProjectHostSetupOption[]
  selectedGroup: 'unfiltered' | 'combined' | 'separate'
} {
  const rowMetaByKey = new Map<string, ReadySetupRowMeta>()
  for (let index = 0; index < options.length; index += 1) {
    const setup = setups[index]
    rowMetaByKey.set(getRowKey(options[index]), {
      surface: getProjectSetupExecutionSurface(setup),
      separate: isSeparateProjectSetup(setup, groupingSettings),
      combinedKey:
        resolveProjectGroupingMode(setup, groupingSettings) === 'repository'
          ? `${setup.hostId}\0${getProjectCheckoutKey(setup)}`
          : undefined
    })
  }

  let groupFiltered = options
  let selectedGroup: 'unfiltered' | 'combined' | 'separate' = 'unfiltered'

  if (groupingSettings && selected) {
    const selectedRow = options.find(
      (option) => option.id === selected.projectHostSetupId && option.hostId === selected.hostId
    )
    if (selectedRow) {
      const directByHostPath = indexDirectRowsByHostPath(options, rowMetaByKey, getRowKey)
      const physicalOf = (option: ReadyProjectHostSetupOption): ReadyProjectHostSetupOption =>
        findMergedShownRow(option, hostById, directByHostPath, rowMetaByKey, getRowKey) ?? option
      const selectedPhysical = physicalOf(selectedRow)
      const selectedSeparate = Boolean(rowMetaByKey.get(getRowKey(selectedPhysical))?.separate)
      selectedGroup = selectedSeparate ? 'separate' : 'combined'
      groupFiltered = options.filter((option) => {
        const physical = physicalOf(option)
        return selectedSeparate
          ? physical === selectedPhysical
          : !rowMetaByKey.get(getRowKey(physical))?.separate
      })
    }
  }

  return {
    options: collapseMergedHostCheckouts(
      selectedFirst(groupFiltered, selected).filter(dedupeByHost(rowMetaByKey, getRowKey)),
      hostById,
      rowMetaByKey,
      getRowKey
    ),
    selectedGroup
  }
}

// Per-host dedupe keeps the first row, so a host with several checkouts shows the selected one.
function selectedFirst(
  options: readonly ReadyProjectHostSetupOption[],
  selected: SelectedProjectHostSetup | null | undefined
): readonly ReadyProjectHostSetupOption[] {
  const isSelected = (option: ReadyProjectHostSetupOption): boolean =>
    option.id === selected?.projectHostSetupId && option.hostId === selected.hostId
  return selected
    ? [...options.filter(isSelected), ...options.filter((option) => !isSelected(option))]
    : options
}

// One row per host; the project picker lists a host's other checkouts, so Run on only switches host.
// Combined checkouts have no picker entry of their own, so each keeps its row.
function dedupeByHost(
  rowMetaByKey: ReadonlyMap<string, ReadySetupRowMeta>,
  getRowKey: (option: ReadyProjectHostSetupOption) => string
): (option: ReadyProjectHostSetupOption) => boolean {
  const seen = new Set<string>()
  return (option) => {
    const key = rowMetaByKey.get(getRowKey(option))?.combinedKey ?? option.hostId
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  }
}

function isDirectRow(
  option: ReadyProjectHostSetupOption,
  rowMetaByKey: ReadonlyMap<string, ReadySetupRowMeta>,
  getRowKey: (option: ReadyProjectHostSetupOption) => string
): boolean {
  return rowMetaByKey.get(getRowKey(option))?.surface === option.hostId
}

function indexDirectRowsByHostPath(
  options: readonly ReadyProjectHostSetupOption[],
  rowMetaByKey: ReadonlyMap<string, ReadySetupRowMeta>,
  getRowKey: (option: ReadyProjectHostSetupOption) => string
): Map<string, ReadyProjectHostSetupOption> {
  const firstByHostPath = new Map<string, ReadyProjectHostSetupOption>()
  for (const option of options) {
    if (!isDirectRow(option, rowMetaByKey, getRowKey)) {
      continue
    }
    const key = `${option.hostId}\0${normalizeRuntimePathForComparison(option.path)}`
    if (!firstByHostPath.has(key)) {
      firstByHostPath.set(key, option)
    }
  }
  return firstByHostPath
}

function findMergedShownRow(
  option: ReadyProjectHostSetupOption,
  hostById: ReadonlyMap<ExecutionHostId, ExecutionHostRegistryEntry>,
  directByHostPath: ReadonlyMap<string, ReadyProjectHostSetupOption>,
  rowMetaByKey: ReadonlyMap<string, ReadySetupRowMeta>,
  getRowKey: (option: ReadyProjectHostSetupOption) => string
): ReadyProjectHostSetupOption | null {
  if (!isDirectRow(option, rowMetaByKey, getRowKey)) {
    return null
  }
  const mergedIntoHostId = hostById.get(option.hostId)?.mergedIntoHostId
  if (!mergedIntoHostId) {
    return null
  }
  const shown = directByHostPath.get(
    `${mergedIntoHostId}\0${normalizeRuntimePathForComparison(option.path)}`
  )
  return shown && shown !== option ? shown : null
}

// SSH and managed server may report the same machine/checkout; keep the picker’s current route. Distinct paths remain separate checkouts.
function collapseMergedHostCheckouts(
  options: readonly ReadyProjectHostSetupOption[],
  hostById: ReadonlyMap<ExecutionHostId, ExecutionHostRegistryEntry>,
  rowMetaByKey: ReadonlyMap<string, ReadySetupRowMeta>,
  getRowKey: (option: ReadyProjectHostSetupOption) => string
): ReadyProjectHostSetupOption[] {
  // Why indexed: combined checkouts keep one row each, so a scan per row would be quadratic.
  const directByHostPath = indexDirectRowsByHostPath(options, rowMetaByKey, getRowKey)
  const aliasesByShown = new Map<ReadyProjectHostSetupOption, ProjectHostSetupSelection[]>()
  const aliasedRows = new Set<ReadyProjectHostSetupOption>()
  for (const option of options) {
    const shown = findMergedShownRow(option, hostById, directByHostPath, rowMetaByKey, getRowKey)
    if (shown) {
      aliasedRows.add(option)
      const aliases = aliasesByShown.get(shown) ?? []
      aliases.push({ id: option.id, hostId: option.hostId })
      aliasesByShown.set(shown, aliases)
    }
  }
  return options
    .filter((option) => !aliasedRows.has(option))
    .map((option) => {
      const aliasSetups = aliasesByShown.get(option)
      return aliasSetups ? { ...option, aliasSetups } : option
    })
}
