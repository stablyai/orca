import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { rowShareRef } from '../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import type { WorkspaceSessionEntriesPatch } from '../../../shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  peekSavedPartition,
  type SavedPartitionCacheOwner
} from '../terminal/surface/saved-partition-layout-cache'
import { createBrowserWorkspaceOwnershipPredicate } from './browser-workspace-ownership-predicate'
import {
  CLOSE_INTENT_FIELD_SET,
  createMarkdownFileOwnershipClassifier,
  fenceCloseIntentEntriesDiff
} from './window-view-close-intent-frontmatter-fence'
import type { CloseIntentProvenanceTracker } from './window-view-close-intent-provenance'
import {
  RUNTIME_LAYOUT_WORKSPACE_FIELD_SET,
  SECONDARY_PRESERVED_GLOBAL_FIELD_SET
} from './window-view-global-field-fence'
import {
  filterRecordByKeys,
  isOwnedBySender,
  type WorkspaceOwnerLookup
} from './window-view-record-fence'
import {
  fenceWindowSessionPatch,
  WORKSPACE_KEYED_FIELD_SET,
  type FencedWindowViewUpdate
} from './window-view-save-fence'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function collectOwnedTabIds(
  stored: WorkspaceSessionState,
  ownsWorkspace: (ws: string) => boolean,
  incomingTabsByWorktree?: WorkspaceSessionState['tabsByWorktree']
): Set<string> {
  const ownedTabIds = new Set<string>()
  const foreignTabIds = new Set<string>()
  for (const [workspaceKey, tabs] of Object.entries(stored.tabsByWorktree ?? {})) {
    const target = ownsWorkspace(workspaceKey) ? ownedTabIds : foreignTabIds
    for (const tab of tabs ?? []) {
      target.add(tab.id)
    }
  }
  for (const [workspaceKey, tabs] of Object.entries(incomingTabsByWorktree ?? {})) {
    if (!ownsWorkspace(workspaceKey)) {
      continue
    }
    for (const tab of tabs ?? []) {
      if (typeof tab?.id === 'string' && !foreignTabIds.has(tab.id)) {
        ownedTabIds.add(tab.id)
      }
    }
  }
  return ownedTabIds
}

/** Fence a session:patch-entries payload before applying it to the stored partition. */
export function fenceWindowSessionEntriesPatch(
  stored: WorkspaceSessionState,
  incoming: WorkspaceSessionEntriesPatch,
  hostId: string | null | undefined,
  senderWindowKey: string,
  ownerOf: WorkspaceOwnerLookup,
  hasSecondaryClaims?: boolean,
  closeIntentProvenance?: CloseIntentProvenanceTracker,
  cacheOwner?: SavedPartitionCacheOwner | null
): {
  readonly entriesPatch: WorkspaceSessionEntriesPatch
  readonly windowViewUpdate: FencedWindowViewUpdate | null
  readonly rejectedForeignWrite: boolean
} {
  if (hasSecondaryClaims === false && senderWindowKey === MAIN_WINDOW_KEY) {
    if (incoming.fields) {
      closeIntentProvenance?.syncSingleWindowMainSave(stored, incoming.fields, true)
    }
    if (incoming.entries) {
      closeIntentProvenance?.syncSingleWindowMainEntriesPatch(stored, incoming.entries)
    }
    return { entriesPatch: incoming, windowViewUpdate: null, rejectedForeignWrite: false }
  }
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  const ownsWorkspace = (ws: string): boolean =>
    isOwnedBySender(ownerOf, senderWindowKey, partition, ws)
  let ownedTabIdsCache: Set<string> | null = null
  let incomingOwnedTabIdsCache: Set<string> | null = null
  const getIncomingTabsByWorktree = (): WorkspaceSessionState['tabsByWorktree'] | undefined => {
    const rawIncomingTabsSet = incoming.entries.tabsByWorktree?.set
    const incomingEntryTabs: WorkspaceSessionState['tabsByWorktree'] | undefined = isPlainRecord(
      rawIncomingTabsSet
    )
      ? Object.fromEntries(
          Object.entries(rawIncomingTabsSet).filter(
            (entry): entry is [string, WorkspaceSessionState['tabsByWorktree'][string]] =>
              Array.isArray(entry[1])
          )
        )
      : undefined
    return incoming.fields.tabsByWorktree || incomingEntryTabs
      ? {
          ...incoming.fields.tabsByWorktree,
          ...incomingEntryTabs
        }
      : undefined
  }
  const cachedRefs =
    ORCA_LAYOUT_OWNER_IS_MAIN && cacheOwner
      ? peekSavedPartition(partition, stored, cacheOwner)?.refs
      : undefined
  const ownsTab = (tabId: string): boolean => {
    if (cachedRefs) {
      let foreignInStored = false
      for (const wsKey of cachedRefs.byKey.keysFor(rowShareRef(tabId))) {
        if (ownsWorkspace(wsKey)) {
          return true
        }
        foreignInStored = true
      }
      if (foreignInStored) {
        return false
      }
      if (incomingOwnedTabIdsCache === null) {
        incomingOwnedTabIdsCache = new Set<string>()
        for (const [workspaceKey, tabs] of Object.entries(getIncomingTabsByWorktree() ?? {})) {
          if (!ownsWorkspace(workspaceKey)) {
            continue
          }
          for (const tab of tabs ?? []) {
            if (typeof tab?.id === 'string') {
              incomingOwnedTabIdsCache.add(tab.id)
            }
          }
        }
      }
      return incomingOwnedTabIdsCache.has(tabId)
    }
    if (ownedTabIdsCache === null) {
      ownedTabIdsCache = collectOwnedTabIds(stored, ownsWorkspace, getIncomingTabsByWorktree())
    }
    return ownedTabIdsCache.has(tabId)
  }
  let markdownClassifierCache: ReturnType<typeof createMarkdownFileOwnershipClassifier> | null =
    null
  const isNonForeignMarkdownFile = (fileId: string): boolean => {
    markdownClassifierCache ??= createMarkdownFileOwnershipClassifier(
      stored,
      incoming.fields,
      ownerOf,
      senderWindowKey,
      partition
    )
    return markdownClassifierCache(fileId) !== 'foreign'
  }

  const hasFields = Object.keys(incoming.fields).length > 0
  const {
    patch: fencedFields,
    windowViewUpdate,
    rejectedForeignWrite: fieldsRejected
  } = hasFields
    ? fenceWindowSessionPatch(
        stored,
        incoming.fields,
        hostId,
        senderWindowKey,
        ownerOf,
        hasSecondaryClaims,
        closeIntentProvenance
      )
    : { patch: incoming.fields, windowViewUpdate: null, rejectedForeignWrite: false }
  let rejectedForeignWrite = fieldsRejected
  const fencedEntries: WorkspaceSessionEntriesPatch['entries'] = {}
  for (const [field, diff] of Object.entries(incoming.entries)) {
    if (!diff) {
      continue
    }
    if (senderWindowKey !== MAIN_WINDOW_KEY && SECONDARY_PRESERVED_GLOBAL_FIELD_SET.has(field)) {
      rejectedForeignWrite = true
      continue
    }
    if (CLOSE_INTENT_FIELD_SET.has(field)) {
      const merged = fenceCloseIntentEntriesDiff({
        stored,
        field,
        diff,
        ownerOf,
        senderWindowKey,
        provenance: closeIntentProvenance
      })
      if (merged) {
        Object.assign(fencedEntries, { [field]: merged })
      }
      continue
    }
    const rawSet: unknown = diff.set
    const keepKey =
      WORKSPACE_KEYED_FIELD_SET.has(field) || RUNTIME_LAYOUT_WORKSPACE_FIELD_SET.has(field)
        ? ownsWorkspace
        : field === 'browserPagesByWorkspace'
          ? createBrowserWorkspaceOwnershipPredicate(
              stored,
              ownsWorkspace,
              incoming.fields,
              isPlainRecord(rawSet) ? rawSet : undefined
            )
          : field === 'localOnlyScrollbackByTabId' || field === 'terminalLayoutsByTabId'
            ? ownsTab
            : field === 'markdownFrontmatterVisible'
              ? isNonForeignMarkdownFile
              : null
    if (!keepKey) {
      Object.assign(fencedEntries, { [field]: diff })
      continue
    }
    const rawSetCount = isPlainRecord(rawSet) ? Object.keys(rawSet).length : 0
    const rawRemoveCount = diff.remove?.length ?? 0
    const filteredSet = isPlainRecord(rawSet) ? filterRecordByKeys(rawSet, keepKey) : undefined
    const filteredRemove = diff.remove?.filter(keepKey)
    const filteredSetCount = filteredSet !== undefined ? Object.keys(filteredSet).length : 0
    const filteredRemoveCount = filteredRemove?.length ?? 0
    if (filteredSetCount < rawSetCount || filteredRemoveCount < rawRemoveCount) {
      rejectedForeignWrite = true
    }
    if (filteredSetCount > 0 || filteredRemoveCount > 0) {
      Object.assign(fencedEntries, {
        [field]: {
          set: filteredSet ?? {},
          remove: filteredRemove ?? []
        }
      })
    }
  }
  return {
    entriesPatch: { fields: fencedFields, entries: fencedEntries },
    windowViewUpdate,
    rejectedForeignWrite
  }
}
