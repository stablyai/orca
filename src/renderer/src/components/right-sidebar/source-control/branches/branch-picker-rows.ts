import type {
  RuntimeGitLocalBranches,
  RuntimeRepoSearchRefs
} from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { BranchSwitchTarget } from '#shared/git/branch-switch-target'
import { isBranchNameValid } from '#shared/git/branch-switch-target'
import { branchRefLabel } from '#shared/git/refs/branch-ref-label'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'

const LOCAL_BRANCH_WINDOW = 50
const BRANCH_PICKER_ROW_LIMIT = 100

export type BranchPickerRow = {
  target: BranchSwitchTarget
  label: string
  current?: boolean
  committedAt?: number
  /** Names exactly what was typed, directly or as its remote branch. */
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
  const normalized = foldSearchText(name)
  // The picker already turned the typed spaces into hyphens.
  const searchWords = toSearchWords(name.replaceAll('-', ' '))
  const current: BranchPickerRow[] = []
  const exact: BranchPickerRow[] = []
  const prefix: BranchPickerRow[] = []
  const rest: BranchPickerRow[] = []
  const remoteRows = remote?.refDetails ?? []
  const typedRemote = localNames.has(name)
    ? undefined
    : remoteRows.find((ref) => branchRefLabel(ref.refName) === name)
  for (const row of localRows) {
    const label = foldSearchText(row.label)
    if (row.current) {
      current.push(row.label === typedRemote?.localBranchName ? { ...row, exact: true } : row)
    } else if (row.label === name || row.label === typedRemote?.localBranchName) {
      exact.push({ ...row, exact: true })
    } else if (label.startsWith(normalized)) {
      prefix.push(row)
    } else if (searchWords.every((word) => includesComposedSearchText(label, word))) {
      rest.push(row)
    }
  }
  const rows = [...current, ...exact, ...prefix, ...rest].slice(0, LOCAL_BRANCH_WINDOW)
  const isExactRemote = (ref: (typeof remoteRows)[number]): boolean =>
    ref.localBranchName === name || branchRefLabel(ref.refName) === name
  const canCreate =
    isBranchNameValid(name) && !localNames.has(name) && !remoteRows.some(isExactRemote)
  for (const ref of remoteRows) {
    if (ref.refName.startsWith('refs/heads/') || localNames.has(ref.localBranchName)) {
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
