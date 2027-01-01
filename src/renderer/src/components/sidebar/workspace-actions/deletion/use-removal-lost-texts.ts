import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import { areNativeChatComposerDraftsLoaded } from '@/store/native-chat/drafts/native-chat-composer-draft-listing'
import {
  getNativeChatComposerDraftInventoryVersion,
  subscribeToNativeChatComposerDraftInventory
} from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store'
import {
  removedTwinEntityIds,
  type RemovedTwinEntityIds
} from '@/store/repos/removed-twin-entity-ids'
import type { WorktreePurgeTarget } from '@/store/slices/worktrees/teardown/purge/worktree-purge-target'
import {
  collectRemovalLostTexts,
  removalLostTextLines,
  type RemovedProject
} from './removal-lost-texts'

// One string keeps the selector's result comparable; no file name holds a NUL.
const SEPARATOR = '\u0000'

const removedNow = (targets: readonly WorktreePurgeTarget[]): RemovedTwinEntityIds =>
  removedTwinEntityIds(useAppStore.getState(), targets)

/** Tabs a project removal closes in workspaces another host keeps. */
export function useRemovedTwinEntityIds(
  targets: readonly WorktreePurgeTarget[]
): RemovedTwinEntityIds {
  // Only these workspaces' tabs: the attribution itself reads far more than a dialog may watch.
  const tabs = useAppStoreFields(
    ['tabsByWorktree', 'unifiedTabsByWorktree', 'ptyIdsByTabId'],
    (s) =>
      JSON.stringify(
        targets.map(({ id }) => [
          s.tabsByWorktree[id]?.map((tab) => [tab.id, s.ptyIdsByTabId[tab.id]]),
          s.unifiedTabsByWorktree[id]?.map((tab) => tab.entityId)
        ])
      )
  )
  return useMemo(() => (tabs ? removedNow(targets) : {}), [tabs, targets])
}

/** True only after saved composer drafts have loaded without giving up. */
export function useNativeChatComposerDraftsLoaded(): boolean {
  useEffect(() => {
    void hydrateNativeChatComposerDrafts()
  }, [])
  return useSyncExternalStore(
    subscribeToNativeChatComposerDraftInventory,
    areNativeChatComposerDraftsLoaded
  )
}

/** What a removal dialog says goes besides unsaved open files; no lines when there is none. */
export function useRemovalLostTextLines(
  targets: readonly WorktreePurgeTarget[],
  projects?: readonly RemovedProject[],
  removedTwinIds?: RemovedTwinEntityIds,
  options?: { includeSavedTerminals?: boolean }
): readonly string[] {
  const t = useTranslate()
  const includeSavedTerminals = options?.includeSavedTerminals ?? true
  // Drafts live outside the store, so load completion or cross-window writes recount them while open.
  const draftVersion = useSyncExternalStore(
    subscribeToNativeChatComposerDraftInventory,
    getNativeChatComposerDraftInventoryVersion
  )
  useEffect(() => {
    void hydrateNativeChatComposerDrafts()
  }, [])
  const joined = useAppStoreFields(
    [
      'repos',
      'strandedEditorDrafts',
      'tabsByWorktree',
      'unifiedTabsByWorktree',
      'ptyIdsByTabId',
      'terminalLayoutsByTabId',
      'localOnlyScrollbackByTabId',
      'wslMovedProjects'
    ],
    (s) =>
      recomputeOn([draftVersion], () => {
        const lost = collectRemovalLostTexts(s, targets, projects, removedTwinIds)
        return removalLostTextLines(
          includeSavedTerminals ? lost : { ...lost, savedTerminals: 0 },
          t
        ).join(SEPARATOR)
      })
  )
  return joined ? joined.split(SEPARATOR) : []
}
