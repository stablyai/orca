import type {
  RuntimeGitLocalBranches,
  RuntimeRepoSearchRefs
} from '../../../../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { BranchSwitchTarget } from '../../../../../../shared/git/branch-switch-target'
import { isBranchNameValid } from '../../../../../../shared/git/branch-switch-target'
import { branchRefLabel } from '../../../../../../shared/git/refs/branch-ref-label'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'

export const LOCAL_BRANCH_WINDOW = 50
export const BRANCH_PICKER_ROW_LIMIT = 100

export type BranchPickerRow = {
  target: BranchSwitchTarget
  label: string
  current?: boolean
  committedAt?: number
  /** Names exactly what was typed. */
  exact?: boolean
  /** The name may still turn out to be an existing branch. */
  searching?: boolean
}
export function indexLocalBranchRows(
  local: RuntimeGitLocalBranches,
  currentPath: string
): BranchPickerRow[] {
  const normalizedCurrent = normalizeRuntimePathForComparison(currentPath)
  const rows: BranchPickerRow[] = []
  for (const name of local.branches) {
    const path =
      local.worktreePaths && Object.hasOwn(local.worktreePaths, name)
        ? local.worktreePaths[name]
        : undefined
    const isCurrent = name === local.current
    if (!isCurrent && path && normalizeRuntimePathForComparison(path) !== normalizedCurrent) {
      continue
    }
    rows.push({
      target: { kind: 'local', name },
      label: name,
      current: isCurrent,
      committedAt:
        local.committedAt && Object.hasOwn(local.committedAt, name)
          ? local.committedAt[name]
          : undefined
    })
  }
  return rows.sort(
    (a, b) =>
      Number(Boolean(b.current)) - Number(Boolean(a.current)) ||
      (b.committedAt ?? 0) - (a.committedAt ?? 0)
  )
}
export function branchPickerRows(
  localRows: BranchPickerRow[],
  localNames: Set<string>,
  remote: RuntimeRepoSearchRefs | null,
  query: string,
  settled: boolean
): BranchPickerRow[] {
  const name = query.trim()
  const normalized = name.toLowerCase()
  const current: BranchPickerRow[] = []
  const exact: BranchPickerRow[] = []
  const prefix: BranchPickerRow[] = []
  const rest: BranchPickerRow[] = []
  for (const row of localRows) {
    const label = row.label.toLowerCase()
    if (row.current) {
      current.push(row)
    } else if (row.label === name) {
      exact.push({ ...row, exact: true })
    } else if (label.startsWith(normalized)) {
      prefix.push(row)
    } else if (label.includes(normalized)) {
      rest.push(row)
    }
  }
  const rows = [...current, ...exact, ...prefix, ...rest].slice(0, LOCAL_BRANCH_WINDOW)
  const remoteRows = remote?.refDetails ?? []
  const isExactRemote = (ref: (typeof remoteRows)[number]): boolean =>
    ref.localBranchName === name || branchRefLabel(ref.refName) === name
  const canCreate =
    isBranchNameValid(name) && !localNames.has(name) && !remoteRows.some(isExactRemote)
  // Why: typing `origin/main` must still offer it when local `main` exists; switching resolves to that branch.
  const isTypedTrackingRef = (ref: (typeof remoteRows)[number]): boolean =>
    branchRefLabel(ref.refName) === name &&
    !localNames.has(name) &&
    localRows.some((row) => !row.current && row.label === ref.localBranchName)
  for (const ref of remoteRows) {
    if (
      ref.refName.startsWith('refs/heads/') ||
      (localNames.has(ref.localBranchName) && !isTypedTrackingRef(ref))
    ) {
      continue
    }
    if (rows.length >= BRANCH_PICKER_ROW_LIMIT - Number(canCreate)) {
      break
    }
    rows.push({
      target: { kind: 'remote', name: ref.refName.replace(/^refs\/remotes\//, '') },
      label: ref.refName.replace(/^refs\/remotes\//, ''),
      exact: isExactRemote(ref)
    })
  }
  if (canCreate) {
    rows.push({ target: { kind: 'new', name }, label: name, exact: true, searching: !settled })
  }
  return rows
}
