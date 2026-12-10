import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  TERMINAL_TITLE_SCOPE,
  TITLE_OUTPUT_FIELDS,
  UNIFIED_TITLE_SCOPE,
  titleWriteHosts
} from './workspace-session-title-partitions'

const SEAM_GLOBAL_KEYED_SESSION_FIELDS = [
  'activeRepoId',
  'activeWorkspaceKey',
  'activeWorkspaceExecutionHostId',
  'activeWorktreeId',
  'activeTabId',
  'browserUrlHistory',
  'workspaceDocHistory',
  'clientHostedBrowserCloseIntentsByEnvironment',
  'pairedTerminalTabCloseIntentsByEnvironment'
] as const

export const [
  ACTIVE_REPO_KEYED_FIELD,
  ACTIVE_WORKSPACE_KEYED_FIELD,
  ACTIVE_EXECUTION_HOST_KEYED_FIELD,
  ACTIVE_WORKTREE_KEYED_FIELD,
  ACTIVE_GLOBAL_TAB_KEYED_FIELD,
  BROWSER_HISTORY_KEYED_FIELD,
  WORKSPACE_DOC_HISTORY_KEYED_FIELD,
  BROWSER_CLOSE_INTENTS_KEYED_FIELD,
  TERMINAL_CLOSE_INTENTS_KEYED_FIELD
] = SEAM_GLOBAL_KEYED_SESSION_FIELDS

/** Global session fields routed directly to local (and non-local slices carrying entries in the same flush). */
export const GLOBAL_KEYED_SESSION_FIELDS: ReadonlySet<string> = new Set(
  SEAM_GLOBAL_KEYED_SESSION_FIELDS
)

const SEAM_DIRECT_WORKTREE_KEYED_FIELDS = [
  'lastVisitedAtByWorktreeId',
  'activeTabIdByWorktree',
  'activeBrowserTabIdByWorktree',
  'defaultTerminalTabsAppliedByWorktreeId'
] as const

export const [
  LAST_VISITED_KEYED_FIELD,
  ACTIVE_TAB_KEYED_FIELD,
  ACTIVE_BROWSER_TAB_KEYED_FIELD,
  DEFAULT_TABS_APPLIED_KEYED_FIELD
] = SEAM_DIRECT_WORKTREE_KEYED_FIELDS

/** Worktree-keyed map fields written 1-to-1 with O(changed) `readRecordChanges` diffs. */
export const DIRECT_WORKTREE_KEYED_FIELDS: ReadonlySet<string> = new Set(
  SEAM_DIRECT_WORKTREE_KEYED_FIELDS
)

const SEAM_FILTERED_WORKTREE_KEYED_FIELDS = [
  'activeGroupIdByWorktree',
  'activeTabTypeByWorktree',
  'activeFileIdByWorktree'
] as const

export const [ACTIVE_GROUP_KEYED_FIELD, ACTIVE_TAB_TYPE_KEYED_FIELD, ACTIVE_FILE_ID_KEYED_FIELD] =
  SEAM_FILTERED_WORKTREE_KEYED_FIELDS

const SEAM_TERMINAL_LAYOUT_KEYED_FIELDS = ['terminalLayoutsByTabId'] as const

export const [TERMINAL_LAYOUTS_KEYED_FIELD] = SEAM_TERMINAL_LAYOUT_KEYED_FIELDS

const SEAM_MAIN_OWNED_LAYOUT_KEYED_FIELDS = [
  'groupsByWorktree',
  'layoutByWorktree',
  'ptyIdsByTabId',
  'lastKnownRelayPtyIdByTabId'
] as const

export const [
  GROUPS_BY_WORKTREE_KEYED_FIELD,
  LAYOUT_BY_WORKTREE_KEYED_FIELD,
  PTY_IDS_BY_TAB_KEYED_FIELD,
  LAST_KNOWN_RELAY_PTY_KEYED_FIELD
] = SEAM_MAIN_OWNED_LAYOUT_KEYED_FIELDS

const SEAM_SLEEPING_AGENT_KEYED_FIELDS = ['sleepingAgentSessionsByPaneKey'] as const

export const [SLEEPING_AGENTS_KEYED_FIELD] = SEAM_SLEEPING_AGENT_KEYED_FIELDS

const SEAM_TERMINAL_PRESENCE_OUTPUT_FIELDS = [
  'activeWorktreeIdsOnShutdown',
  'remoteSessionIdsByTabId',
  'activeConnectionIdsAtShutdown'
] as const

const SEAM_TERMINAL_TAB_OUTPUT_FIELDS = [
  TERMINAL_TITLE_SCOPE,
  TERMINAL_LAYOUTS_KEYED_FIELD,
  'localOnlyScrollbackByTabId',
  ...SEAM_TERMINAL_PRESENCE_OUTPUT_FIELDS
] as const

export const SEAM_UNIFIED_TAB_OUTPUT_FIELDS = [
  'unifiedTabs',
  'tabGroups',
  'tabGroupLayouts',
  ACTIVE_GROUP_KEYED_FIELD
] as const

export const KEYED_OUTPUT_FIELDS: ReadonlySet<string> = new Set([
  ...TITLE_OUTPUT_FIELDS,
  ...(ORCA_LAYOUT_OWNER_IS_MAIN
    ? [
        TERMINAL_LAYOUTS_KEYED_FIELD,
        SLEEPING_AGENTS_KEYED_FIELD,
        'localOnlyScrollbackByTabId',
        ...SEAM_TERMINAL_PRESENCE_OUTPUT_FIELDS
      ]
    : []),
  ...GLOBAL_KEYED_SESSION_FIELDS,
  ...DIRECT_WORKTREE_KEYED_FIELDS,
  ...SEAM_FILTERED_WORKTREE_KEYED_FIELDS
])

export function isKeyedSessionInput(input: string): boolean {
  return (
    input === TERMINAL_TITLE_SCOPE ||
    input === UNIFIED_TITLE_SCOPE ||
    (ORCA_LAYOUT_OWNER_IS_MAIN &&
      (input === TERMINAL_LAYOUTS_KEYED_FIELD ||
        input === GROUPS_BY_WORKTREE_KEYED_FIELD ||
        input === LAYOUT_BY_WORKTREE_KEYED_FIELD ||
        input === PTY_IDS_BY_TAB_KEYED_FIELD ||
        input === LAST_KNOWN_RELAY_PTY_KEYED_FIELD ||
        input === SLEEPING_AGENTS_KEYED_FIELD)) ||
    GLOBAL_KEYED_SESSION_FIELDS.has(input) ||
    DIRECT_WORKTREE_KEYED_FIELDS.has(input) ||
    input === ACTIVE_GROUP_KEYED_FIELD ||
    input === ACTIVE_TAB_TYPE_KEYED_FIELD ||
    input === ACTIVE_FILE_ID_KEYED_FIELD
  )
}

/** Exact WorkspaceSessionPatch output fields produced by a keyed input on the main-owned path. */
export function keyedInputOutputFields(input: string): readonly string[] | null {
  if (GLOBAL_KEYED_SESSION_FIELDS.has(input) || DIRECT_WORKTREE_KEYED_FIELDS.has(input)) {
    return [input]
  }
  if (input === ACTIVE_TAB_TYPE_KEYED_FIELD) {
    return [ACTIVE_TAB_TYPE_KEYED_FIELD]
  }
  if (input === ACTIVE_FILE_ID_KEYED_FIELD) {
    return [ACTIVE_FILE_ID_KEYED_FIELD, ACTIVE_TAB_TYPE_KEYED_FIELD]
  }
  if (input === TERMINAL_LAYOUTS_KEYED_FIELD || input === SLEEPING_AGENTS_KEYED_FIELD) {
    return [input]
  }
  if (
    input === UNIFIED_TITLE_SCOPE ||
    input === ACTIVE_GROUP_KEYED_FIELD ||
    input === GROUPS_BY_WORKTREE_KEYED_FIELD ||
    input === LAYOUT_BY_WORKTREE_KEYED_FIELD
  ) {
    return SEAM_UNIFIED_TAB_OUTPUT_FIELDS
  }
  if (input === TERMINAL_TITLE_SCOPE) {
    return SEAM_TERMINAL_TAB_OUTPUT_FIELDS
  }
  if (input === PTY_IDS_BY_TAB_KEYED_FIELD || input === LAST_KNOWN_RELAY_PTY_KEYED_FIELD) {
    return SEAM_TERMINAL_PRESENCE_OUTPUT_FIELDS
  }
  return null
}

export function keyedOutputFieldsForInputs(inputs: readonly string[]): Set<string> {
  const outputs = new Set<string>()
  for (const input of inputs) {
    const fields = keyedInputOutputFields(input)
    if (fields) {
      for (const field of fields) {
        outputs.add(field)
      }
    }
  }
  return outputs
}

export function resolveMainOwnedSettledOutputs(
  input: string,
  outputs: ReadonlySet<string>
): Set<string> {
  const exact = keyedInputOutputFields(input)
  const matched = exact
    ? exact.filter(
        (f) =>
          outputs.has(f) &&
          (input === TERMINAL_LAYOUTS_KEYED_FIELD || f !== TERMINAL_LAYOUTS_KEYED_FIELD)
      )
    : []
  if (matched.length > 0) {
    return new Set(matched)
  }
  if (input !== TERMINAL_LAYOUTS_KEYED_FIELD && outputs.has(TERMINAL_LAYOUTS_KEYED_FIELD)) {
    return new Set([...outputs].filter((f) => f !== TERMINAL_LAYOUTS_KEYED_FIELD))
  }
  return new Set(outputs)
}

function hostsHoldingAnyField(
  fields: readonly string[],
  hostIds: ReadonlySet<ExecutionHostId>,
  slices: Partial<Record<ExecutionHostId, WorkspaceSessionPatch>>
): ReadonlySet<ExecutionHostId> {
  return new Set(
    [...hostIds].filter((host) => {
      const slice = slices[host]
      return (
        host === LOCAL_EXECUTION_HOST_ID ||
        (slice && fields.some((field) => Object.hasOwn(slice, field)))
      )
    })
  )
}

function hostsHoldingField(
  field: string,
  hostIds: ReadonlySet<ExecutionHostId>,
  slices: Partial<Record<ExecutionHostId, WorkspaceSessionPatch>>
): ReadonlySet<ExecutionHostId> {
  return hostsHoldingAnyField([field], hostIds, slices)
}

export function keyedWriteHosts(
  input: string,
  hostIds: ReadonlySet<ExecutionHostId>,
  slices: Partial<Record<ExecutionHostId, WorkspaceSessionPatch>>
): ReadonlySet<ExecutionHostId> | null {
  if (input === TERMINAL_TITLE_SCOPE || input === UNIFIED_TITLE_SCOPE) {
    return titleWriteHosts(input, hostIds, slices)
  }
  if (
    input === ACTIVE_GROUP_KEYED_FIELD ||
    (ORCA_LAYOUT_OWNER_IS_MAIN &&
      (input === GROUPS_BY_WORKTREE_KEYED_FIELD || input === LAYOUT_BY_WORKTREE_KEYED_FIELD))
  ) {
    return titleWriteHosts(UNIFIED_TITLE_SCOPE, hostIds, slices)
  }
  if (
    ORCA_LAYOUT_OWNER_IS_MAIN &&
    (input === PTY_IDS_BY_TAB_KEYED_FIELD || input === LAST_KNOWN_RELAY_PTY_KEYED_FIELD)
  ) {
    return new Set(hostIds)
  }
  if (GLOBAL_KEYED_SESSION_FIELDS.has(input) || input === LAST_VISITED_KEYED_FIELD) {
    return new Set(hostIds)
  }
  if (
    DIRECT_WORKTREE_KEYED_FIELDS.has(input) ||
    (ORCA_LAYOUT_OWNER_IS_MAIN &&
      (input === TERMINAL_LAYOUTS_KEYED_FIELD || input === SLEEPING_AGENTS_KEYED_FIELD)) ||
    input === ACTIVE_TAB_TYPE_KEYED_FIELD ||
    input === ACTIVE_FILE_ID_KEYED_FIELD
  ) {
    return hostsHoldingField(input, hostIds, slices)
  }
  return null
}
