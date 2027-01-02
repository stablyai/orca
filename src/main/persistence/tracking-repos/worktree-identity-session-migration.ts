import type {
  BrowserPage,
  BrowserWorkspace
} from '#shared/browser/workspaces/browser-workspace-types'
import {
  browserWorktreeRefMatches,
  remapBrowserWorktreeRef
} from '#shared/browser/workspaces/browser-page-doc-location'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { worktreeWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '#shared/worktree/host-qualified-identity'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { moveMarkdownPreviewOwner } from '#shared/workspace-layout/editor-tabs/markdown-preview-file-id'
import { repointRowArrays, repointRowRecord } from './worktree-identity-row-repoint'

/** Known collision: source overwrites existing target on partial/repeated moves; no revision proves which is newer. */
function moveOwnerKeys<T>(
  record: Record<string, T> | undefined,
  keyPairs: readonly (readonly [string, string])[],
  mapValue: (value: T) => T = (value) => value
): Record<string, T> | undefined {
  let moved: Record<string, T> | undefined
  for (const [oldKey, newKey] of keyPairs) {
    if (!record || !(oldKey in record)) {
      continue
    }
    moved ??= { ...record }
    moved[newKey] = mapValue(record[oldKey])
    delete moved[oldKey]
  }
  return moved
}

function moveBrowserPages(
  pagesByWorkspace: WorkspaceSessionState['browserPagesByWorkspace'],
  oldWorktreeId: string,
  withNewBrowserWorktreeId: (page: BrowserPage) => BrowserPage
): WorkspaceSessionState['browserPagesByWorkspace'] {
  if (!pagesByWorkspace) {
    return undefined
  }
  let changed = false
  const moved = { ...pagesByWorkspace }
  for (const [workspaceId, pages] of Object.entries(moved)) {
    if (!pages.some((page) => browserWorktreeRefMatches(page, oldWorktreeId))) {
      continue
    }
    moved[workspaceId] = pages.map(withNewBrowserWorktreeId)
    changed = true
  }
  return changed ? moved : undefined
}

/** A preview's id names its document's owner, whichever workspace shows it. */
function movePreviewTabs(
  unifiedTabs: NonNullable<WorkspaceSessionState['unifiedTabs']>,
  withNewPreviewOwner: (fileId: string) => string
): WorkspaceSessionState['unifiedTabs'] {
  const movedPreviews = Object.entries(unifiedTabs).filter(([, tabs]) =>
    tabs.some((tab) => withNewPreviewOwner(tab.entityId) !== tab.entityId)
  )
  if (movedPreviews.length === 0) {
    return undefined
  }
  return {
    ...unifiedTabs,
    ...Object.fromEntries(
      movedPreviews.map(([key, tabs]) => [
        key,
        tabs.map((tab) => ({ ...tab, entityId: withNewPreviewOwner(tab.entityId) }))
      ])
    )
  }
}

function moveRecency(
  recency: WorkspaceSessionState['lastVisitedAtByWorktreeId'],
  oldWorktreeId: string,
  newWorktreeId: string
): WorkspaceSessionState['lastVisitedAtByWorktreeId'] {
  if (!recency) {
    return undefined
  }
  const moved = { ...recency }
  let changed = false
  for (const [key, value] of Object.entries(recency)) {
    const rawId = isWorktreeHostIdentity(key) ? getWorktreeIdFromHostIdentity(key) : key
    if (rawId !== oldWorktreeId) {
      continue
    }
    const nextKey = isWorktreeHostIdentity(key)
      ? `${key.slice(0, key.length - rawId.length)}${newWorktreeId}`
      : newWorktreeId
    // Partial migrations can retain both IDs; max prevents recency regression.
    const existing = moved[nextKey]
    moved[nextKey] = existing === undefined ? value : Math.max(existing, value)
    delete moved[key]
    changed = true
  }
  return changed ? moved : undefined
}

/** A new session with the worktree moved, or null; published sessions are never edited. */
export function migrateWorkspaceSessionWorktreeIdentity(
  session: WorkspaceSessionState,
  oldWorktreeId: string,
  newWorktreeId: string,
  options?: { preserveFocus?: boolean }
): WorkspaceSessionState | null {
  const oldWorkspaceKey = worktreeWorkspaceKey(oldWorktreeId)
  const newWorkspaceKey = worktreeWorkspaceKey(newWorktreeId)
  const withNewWorktreeId = <T extends { worktreeId: string }>(value: T): T =>
    value.worktreeId === oldWorktreeId ? { ...value, worktreeId: newWorktreeId } : value
  const oldWorktreePath = splitWorktreeIdForFilesystem(oldWorktreeId)?.worktreePath
  const newWorktreePath = splitWorktreeIdForFilesystem(newWorktreeId)?.worktreePath
  const withNewBrowserWorktreeId = <T extends BrowserPage | BrowserWorkspace>(value: T): T =>
    remapBrowserWorktreeRef(value, oldWorktreeId, newWorktreeId, oldWorktreePath, newWorktreePath)
  let next: WorkspaceSessionState | null = null
  const edit = (): WorkspaceSessionState => (next ??= { ...session })
  const setField = <K extends keyof WorkspaceSessionState>(
    field: K,
    moved: WorkspaceSessionState[K] | undefined
  ): void => {
    if (moved !== undefined) {
      edit()[field] = moved
    }
  }
  const keyPairs: readonly (readonly [string, string])[] = [
    [oldWorktreeId, newWorktreeId],
    [oldWorkspaceKey, newWorkspaceKey]
  ]
  const moveSessionKey = <T>(
    record: Record<string, T> | undefined,
    mapValue?: (value: T) => T
  ): Record<string, T> | undefined => moveOwnerKeys(record, keyPairs, mapValue)

  setField(
    'tabsByWorktree',
    moveSessionKey(session.tabsByWorktree, (tabs) => tabs.map(withNewWorktreeId))
  )
  setField(
    'openFilesByWorktree',
    moveSessionKey(session.openFilesByWorktree, (files) => files.map(withNewWorktreeId))
  )
  setField('activeFileIdByWorktree', moveSessionKey(session.activeFileIdByWorktree))
  setField(
    'browserTabsByWorktree',
    moveSessionKey(session.browserTabsByWorktree, (workspaces) =>
      workspaces.map(withNewBrowserWorktreeId)
    )
  )
  setField(
    'browserPagesByWorkspace',
    moveBrowserPages(session.browserPagesByWorkspace, oldWorktreeId, withNewBrowserWorktreeId)
  )
  // Rehydration requires workspaceId to match its map key; rekeying alone would strand pages.
  setField(
    'clientHostedBrowserPagesByWorktree',
    moveSessionKey(session.clientHostedBrowserPagesByWorktree, (rows) =>
      rows.map((row) =>
        row.workspaceId === oldWorktreeId ? { ...row, workspaceId: newWorktreeId } : row
      )
    )
  )
  setField('activeBrowserTabIdByWorktree', moveSessionKey(session.activeBrowserTabIdByWorktree))
  setField('activeTabTypeByWorktree', moveSessionKey(session.activeTabTypeByWorktree))
  setField('activeTabIdByWorktree', moveSessionKey(session.activeTabIdByWorktree))
  setField(
    'unifiedTabs',
    moveSessionKey(session.unifiedTabs, (tabs) => tabs.map(withNewWorktreeId))
  )
  const withNewPreviewOwner = (fileId: string): string =>
    moveMarkdownPreviewOwner(fileId, oldWorktreeId, newWorktreeId)
  const movedPreviews = movePreviewTabs((next ?? session).unifiedTabs ?? {}, withNewPreviewOwner)
  if (movedPreviews) {
    setField('unifiedTabs', movedPreviews)
    setField(
      'activeFileIdByWorktree',
      Object.fromEntries(
        Object.entries((next ?? session).activeFileIdByWorktree ?? {}).map(([key, fileId]) => [
          key,
          fileId && withNewPreviewOwner(fileId)
        ])
      )
    )
  }
  setField(
    'tabGroups',
    moveSessionKey(session.tabGroups, (groups) => groups.map(withNewWorktreeId))
  )
  setField('tabGroupLayouts', moveSessionKey(session.tabGroupLayouts))
  setField('activeGroupIdByWorktree', moveSessionKey(session.activeGroupIdByWorktree))
  setField(
    'lastVisitedAtByWorktreeId',
    moveRecency(session.lastVisitedAtByWorktreeId, oldWorktreeId, newWorktreeId)
  )
  setField(
    'defaultTerminalTabsAppliedByWorktreeId',
    moveSessionKey(session.defaultTerminalTabsAppliedByWorktreeId)
  )
  if (session.activeWorktreeIdsOnShutdown?.includes(oldWorktreeId)) {
    setField(
      'activeWorktreeIdsOnShutdown',
      session.activeWorktreeIdsOnShutdown.map((id) => (id === oldWorktreeId ? newWorktreeId : id))
    )
  }
  if (!options?.preserveFocus) {
    if (session.activeWorktreeId === oldWorktreeId) {
      setField('activeWorktreeId', newWorktreeId)
    }
    if (
      session.activeWorkspaceKey === oldWorkspaceKey ||
      session.activeWorkspaceKey === oldWorktreeId
    ) {
      setField('activeWorkspaceKey', newWorkspaceKey)
    }
  }
  // Pane/tab/environment-keyed rows still carry worktree IDs in values; explicit typed fields retain census coverage.
  setField(
    'sleepingAgentSessionsByPaneKey',
    repointRowRecord(session.sleepingAgentSessionsByPaneKey, oldWorktreeId, newWorktreeId) ??
      undefined
  )
  setField(
    'terminalSurfaceTombstonesByPaneKey',
    repointRowRecord(session.terminalSurfaceTombstonesByPaneKey, oldWorktreeId, newWorktreeId) ??
      undefined
  )
  setField(
    'closedTerminalTabTombstonesByTabId',
    repointRowRecord(session.closedTerminalTabTombstonesByTabId, oldWorktreeId, newWorktreeId) ??
      undefined
  )
  setField(
    'closedTerminalPanesByPaneKey',
    repointRowRecord(session.closedTerminalPanesByPaneKey, oldWorktreeId, newWorktreeId) ??
      undefined
  )
  setField(
    'clientHostedBrowserCloseIntentsByEnvironment',
    repointRowArrays(
      session.clientHostedBrowserCloseIntentsByEnvironment,
      oldWorktreeId,
      newWorktreeId
    ) ?? undefined
  )
  setField(
    'pairedTerminalTabCloseIntentsByEnvironment',
    repointRowArrays(
      session.pairedTerminalTabCloseIntentsByEnvironment,
      oldWorktreeId,
      newWorktreeId
    ) ?? undefined
  )
  return next
}
