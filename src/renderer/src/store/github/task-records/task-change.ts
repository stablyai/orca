import type { StoreApi } from 'zustand'
import type { AppState } from '../../types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { parseGitHubIssueOrPRLink } from '../../../../../shared/github/repositories/links'
import {
  getGitHubLabelColor,
  mergeGitHubLabelColors,
  setGitHubLabelColor
} from '../../../../../shared/github/work-items/label-colors'

/** One edit's own semantic change: set title or state, add or remove named members (logins lower-cased). */
export type TaskChange = {
  title?: string
  state?: GitHubWorkItem['state']
  stateReason?: GitHubWorkItem['stateReason']
  labels?: Readonly<Record<string, boolean>>
  labelColors?: Readonly<Record<string, string>>
  assignees?: Readonly<Record<string, GitHubAssignableUser | null>>
}
export type TaskFacts = Pick<
  GitHubWorkItem,
  'title' | 'state' | 'stateReason' | 'labels' | 'labelColors' | 'assignees'
>
type TaskSources = readonly (TaskSourceContext | null | undefined)[]
const login = (value: string) => value.toLowerCase()

export function isEmptyTaskChange(change: TaskChange): boolean {
  return (
    change.title === undefined &&
    change.state === undefined &&
    !Object.keys(change.labels ?? {}).length &&
    !Object.keys(change.assignees ?? {}).length
  )
}
/** Applies only the change's own fields and members; a copy that doesn't know its assignees keeps them unknown. */
export function applyTaskChange<T extends TaskFacts>(item: T, change: TaskChange | undefined): T {
  if (!change) {
    return item
  }
  let labels = item.labels
  let labelColors = item.labelColors
  for (const [name, present] of Object.entries(change.labels ?? {})) {
    if (labels.includes(name) !== present) {
      labels = present ? [...labels, name] : labels.filter((value) => value !== name)
    }
    const nextColor = present ? getGitHubLabelColor(change.labelColors, name) : undefined
    if (nextColor && getGitHubLabelColor(labelColors, name) !== nextColor) {
      const nextMap = mergeGitHubLabelColors(labelColors, undefined) ?? {}
      setGitHubLabelColor(nextMap, name, nextColor)
      labelColors = nextMap
    }
  }
  let assignees = item.assignees
  for (const [key, user] of Object.entries(change.assignees ?? {})) {
    if (assignees && assignees.some((value) => login(value.login) === key) !== !!user) {
      assignees = user
        ? [...assignees, user]
        : assignees.filter((value) => login(value.login) !== key)
    }
  }
  return {
    ...item,
    ...(change.title === undefined ? {} : { title: change.title }),
    ...(change.state === undefined ? {} : { state: change.state, stateReason: change.stateReason }),
    labels,
    ...(labelColors === undefined ? {} : { labelColors }),
    ...(assignees === undefined ? {} : { assignees })
  }
}
/** Coalesces a later change over an earlier one: the last set or membership edit per field/member wins. */
export function composeTaskChanges(earlier: TaskChange | undefined, later: TaskChange): TaskChange {
  const mergedLabelColors = mergeGitHubLabelColors(earlier?.labelColors, later.labelColors)
  return {
    title: later.title ?? earlier?.title,
    state: later.state ?? earlier?.state,
    stateReason: later.state === undefined ? earlier?.stateReason : later.stateReason,
    labels: { ...earlier?.labels, ...later.labels },
    ...(mergedLabelColors ? { labelColors: mergedLabelColors } : {}),
    assignees: { ...earlier?.assignees, ...later.assignees }
  }
}
/** Applies a change to each matching copy's current value, leaving its unrelated facts and members alone. */
export function publishTaskChange(
  store: Pick<StoreApi<AppState>, 'getState'>,
  item: GitHubWorkItem,
  change: TaskChange,
  sources: TaskSources
) {
  if (isEmptyTaskChange(change)) {
    return
  }
  store.getState().applyConfirmedIssueChange(item, change)
  const ownerRepo = parseGitHubIssueOrPRLink(item.url)?.slug
  const patch = (row: GitHubWorkItem): Partial<GitHubWorkItem> => {
    const next = applyTaskChange(row, change)
    return {
      ...(change.title === undefined ? {} : { title: next.title }),
      ...(change.state === undefined ? {} : { state: next.state, stateReason: next.stateReason }),
      ...(next.labels === row.labels ? {} : { labels: next.labels }),
      ...(next.labelColors === row.labelColors ? {} : { labelColors: next.labelColors }),
      ...(next.assignees === row.assignees ? {} : { assignees: next.assignees })
    }
  }
  for (const source of sources) {
    store
      .getState()
      .patchWorkItem(item.id, patch, item.repoId, { sourceContext: source, ownerRepo })
  }
}
/**
 * Without a tracked owner (no current binding), other copies take only a confirmed change;
 * the origin keeps its own optimism and rollback, so a failure has nothing to undo here.
 */
export function untrackedTaskOperation(
  store: Pick<StoreApi<AppState>, 'getState'>,
  item: GitHubWorkItem,
  change: TaskChange,
  sources: TaskSources
) {
  return (success: boolean) => {
    if (success) {
      publishTaskChange(store, item, change, sources)
    }
    return success ? applyTaskChange(item, change) : item
  }
}
