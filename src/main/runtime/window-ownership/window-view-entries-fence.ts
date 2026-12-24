import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceSessionEntriesPatch } from '../../../shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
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
import { mergeProtectedEntriesSetValue } from './window-view-protected-entry-merge'
import {
  collectOwnedTabAndLeafIds,
  filterRecordByKeys,
  isOwnedBySender,
  type WorkspaceOwnerLookup
} from './window-view-record-fence'
import {
  fenceWindowSessionPatch,
  WORKSPACE_KEYED_FIELD_SET,
  type FencedWindowViewUpdate
} from './window-view-save-fence'
import { withSharedSplitSelection } from './window-view-shared-split'
import type { WorkspaceShareLookup } from './window-view-split-fence'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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
  shareOf?: WorkspaceShareLookup,
  canDropStoredWorkspace?: (workspace: WorkspaceIdentity) => boolean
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
  const canDropOwnerOf: WorkspaceOwnerLookup | undefined = canDropStoredWorkspace
    ? (ws) => (canDropStoredWorkspace(ws) ? ownerOf(ws) : '__orca_unhydrated_workspace__')
    : undefined
  const canDropWorkspace: ((ws: string) => boolean) | undefined = canDropOwnerOf
    ? (ws) => isOwnedBySender(canDropOwnerOf, senderWindowKey, partition, ws)
    : undefined
  const resolveIncomingTabsByWorktree = (): WorkspaceSessionState['tabsByWorktree'] | undefined => {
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
  let ownedTabIdsCache: Set<string> | null = null
  const ownsTab = (tabId: string): boolean => {
    if (ownedTabIdsCache === null) {
      ownedTabIdsCache = collectOwnedTabAndLeafIds(
        stored,
        ownerOf,
        senderWindowKey,
        partition,
        resolveIncomingTabsByWorktree(),
        shareOf
      ).ownedTabIds
    }
    return ownedTabIdsCache.has(tabId)
  }
  let droppableTabIdsCache: Set<string> | null = null
  const canDropTab: ((tabId: string) => boolean) | undefined = canDropOwnerOf
    ? (tabId) => {
        droppableTabIdsCache ??= collectOwnedTabAndLeafIds(
          stored,
          canDropOwnerOf,
          senderWindowKey,
          partition,
          resolveIncomingTabsByWorktree(),
          shareOf
        ).ownedTabIds
        return droppableTabIdsCache.has(tabId)
      }
    : undefined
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
  let droppableMarkdownClassifierCache: ReturnType<
    typeof createMarkdownFileOwnershipClassifier
  > | null = null
  const canDropMarkdownFile: ((fileId: string) => boolean) | undefined = canDropOwnerOf
    ? (fileId) => {
        droppableMarkdownClassifierCache ??= createMarkdownFileOwnershipClassifier(
          stored,
          incoming.fields,
          canDropOwnerOf,
          senderWindowKey,
          partition
        )
        return droppableMarkdownClassifierCache(fileId) === 'owned'
      }
    : undefined

  const hasFields = Object.keys(incoming.fields).length > 0
  const {
    patch: fencedFields,
    windowViewUpdate: fieldsViewUpdate,
    rejectedForeignWrite: fieldsRejected
  } = hasFields
    ? fenceWindowSessionPatch(
        stored,
        incoming.fields,
        hostId,
        senderWindowKey,
        ownerOf,
        hasSecondaryClaims,
        closeIntentProvenance,
        shareOf,
        canDropStoredWorkspace
      )
    : { patch: incoming.fields, windowViewUpdate: null, rejectedForeignWrite: false }
  const windowViewUpdate =
    senderWindowKey === MAIN_WINDOW_KEY
      ? fieldsViewUpdate
      : withSharedSplitSelection(
          fieldsViewUpdate,
          incoming.entries.activeGroupIdByWorktree?.set,
          shareOf ? { senderWindowKey, partition, shareOf } : undefined,
          ownsWorkspace
        )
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
              isPlainRecord(rawSet) ? rawSet : undefined,
              shareOf ? { senderWindowKey, partition, shareOf } : undefined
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
    const canDropKey = !canDropWorkspace
      ? null
      : WORKSPACE_KEYED_FIELD_SET.has(field) || RUNTIME_LAYOUT_WORKSPACE_FIELD_SET.has(field)
        ? canDropWorkspace
        : field === 'browserPagesByWorkspace'
          ? createBrowserWorkspaceOwnershipPredicate(
              stored,
              canDropWorkspace,
              incoming.fields,
              isPlainRecord(rawSet) ? rawSet : undefined,
              shareOf ? { senderWindowKey, partition, shareOf } : undefined
            )
          : field === 'localOnlyScrollbackByTabId' || field === 'terminalLayoutsByTabId'
            ? canDropTab!
            : field === 'markdownFrontmatterVisible'
              ? canDropMarkdownFile!
              : null
    const rawSetCount = isPlainRecord(rawSet) ? Object.keys(rawSet).length : 0
    const rawRemoveCount = diff.remove?.length ?? 0
    const filteredSet = isPlainRecord(rawSet) ? filterRecordByKeys(rawSet, keepKey) : undefined
    if (filteredSet && canDropKey) {
      const storedFieldMap: unknown = Object.getOwnPropertyDescriptor(stored, field)?.value
      if (isPlainRecord(storedFieldMap)) {
        for (const [key, incomingValue] of Object.entries(filteredSet)) {
          if (!canDropKey(key) && Object.hasOwn(storedFieldMap, key)) {
            Object.defineProperty(filteredSet, key, {
              value: mergeProtectedEntriesSetValue(field, storedFieldMap[key], incomingValue),
              enumerable: true,
              configurable: true,
              writable: true
            })
          }
        }
      }
    }
    const filteredRemove = diff.remove?.filter(
      (key) => keepKey(key) && (!canDropKey || canDropKey(key))
    )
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
