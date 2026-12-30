import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import type { WorkspaceSessionEntriesPatch } from '#shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { isPlainRecord } from '#shared/validation/plain-record'
import { createBrowserWorkspaceOwnershipPredicate } from './browser-workspace-ownership-predicate'
import { buildCanDropHelpers } from './runtime-rehydration-write-gate'
import { createMarkdownFileOwnershipClassifier } from './window-view/window-view-close-intent-frontmatter-fence'
import { RUNTIME_LAYOUT_WORKSPACE_FIELD_SET } from './window-view/window-view-global-field-fence'
import {
  collectOwnedTabAndLeafIds,
  type WorkspaceOwnerLookup
} from './window-view/window-view-record-fence'
import { WORKSPACE_KEYED_FIELD_SET } from './window-view/window-view-save-fence'
import type { WorkspaceShareLookup } from './window-view/window-view-split-fence'

/** What a window may do with the keys of one session record field. */
export type SessionEntryKeyAccess = {
  readonly canWrite: (key: string) => boolean
  /** Unset when the window has loaded every workspace, so it may drop whatever it may write. */
  readonly canDrop?: (key: string) => boolean
}

function incomingTabsByWorktree({
  fields,
  entries
}: WorkspaceSessionEntriesPatch): WorkspaceSessionState['tabsByWorktree'] | undefined {
  const changedTabs: unknown = entries.tabsByWorktree?.set
  if (!isPlainRecord(changedTabs)) {
    return fields.tabsByWorktree
  }
  const tabLists = Object.entries(changedTabs).filter(
    (entry): entry is [string, WorkspaceSessionState['tabsByWorktree'][string]] =>
      Array.isArray(entry[1])
  )
  return { ...fields.tabsByWorktree, ...Object.fromEntries(tabLists) }
}

/** Resolves a field's key access from what its keys name: workspaces, browser workspaces, tabs or Markdown files. */
export function createSessionEntryKeyAccess(params: {
  readonly stored: WorkspaceSessionState
  readonly incoming: WorkspaceSessionEntriesPatch
  readonly partition: ExecutionHostId
  readonly senderWindowKey: string
  readonly ownerOf: WorkspaceOwnerLookup
  readonly ownsWorkspace: (key: string) => boolean
  readonly shareOf?: WorkspaceShareLookup
  readonly canDropStoredWorkspace?: (workspace: WorkspaceIdentity) => boolean
}): (field: string, incomingSet: unknown) => SessionEntryKeyAccess | null {
  const { stored, incoming, partition, senderWindowKey, ownerOf, ownsWorkspace, shareOf } = params
  const incomingTabs = incomingTabsByWorktree(incoming)
  const { canDropOwnerOf, canDropWorkspace, canDropTab } = buildCanDropHelpers({
    ...params,
    incomingTabsByWorktree: incomingTabs
  })
  let ownedTabIds: Set<string> | null = null
  const ownsTab = (tabId: string): boolean => {
    ownedTabIds ??= collectOwnedTabAndLeafIds(
      stored,
      ownerOf,
      senderWindowKey,
      partition,
      incomingTabs,
      shareOf
    ).ownedTabIds
    return ownedTabIds.has(tabId)
  }
  const browserWorkspacesIn = (
    workspaces: (key: string) => boolean,
    incomingSet: unknown
  ): ((browserWorkspaceId: string) => boolean) =>
    createBrowserWorkspaceOwnershipPredicate(
      stored,
      workspaces,
      incoming.fields,
      isPlainRecord(incomingSet) ? incomingSet : undefined,
      shareOf ? { senderWindowKey, partition, shareOf } : undefined
    )
  const markdownFilesOf = (owner: WorkspaceOwnerLookup) =>
    createMarkdownFileOwnershipClassifier(
      stored,
      incoming.fields,
      owner,
      senderWindowKey,
      partition
    )

  return (field, incomingSet) => {
    if (WORKSPACE_KEYED_FIELD_SET.has(field) || RUNTIME_LAYOUT_WORKSPACE_FIELD_SET.has(field)) {
      return { canWrite: ownsWorkspace, canDrop: canDropWorkspace }
    }
    switch (field) {
      case 'browserPagesByWorkspace':
        return {
          canWrite: browserWorkspacesIn(ownsWorkspace, incomingSet),
          canDrop: canDropWorkspace && browserWorkspacesIn(canDropWorkspace, incomingSet)
        }
      case 'localOnlyScrollbackByTabId':
      case 'terminalLayoutsByTabId':
        return { canWrite: ownsTab, canDrop: canDropTab }
      case 'markdownFrontmatterVisible': {
        const ownership = markdownFilesOf(ownerOf)
        const droppable = canDropOwnerOf && markdownFilesOf(canDropOwnerOf)
        return {
          canWrite: (fileId) => ownership(fileId) !== 'foreign',
          canDrop: droppable && ((fileId) => droppable(fileId) === 'owned')
        }
      }
      default:
        return null
    }
  }
}
