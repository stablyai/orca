import { useEffect, useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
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

/** What a removal dialog says goes besides unsaved open files; no lines when there is none. */
export function useRemovalLostTextLines(
  targets: readonly WorktreePurgeTarget[],
  projects?: readonly RemovedProject[],
  removedTwinIds?: RemovedTwinEntityIds,
  options?: { includeSavedTerminals?: boolean }
): readonly string[] {
  const t = useTranslate()
  const includeSavedTerminals = options?.includeSavedTerminals ?? true
  // Drafts live outside the store, so a load that lands while the dialog is open counts them again.
  const [, setDraftsLoaded] = useState(false)
  useEffect(() => {
    let current = true
    void hydrateNativeChatComposerDrafts().then(() => {
      if (current) {
        setDraftsLoaded(true)
      }
    })
    return () => {
      current = false
    }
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
    (s) => {
      const lost = collectRemovalLostTexts(s, targets, projects, removedTwinIds)
      return removalLostTextLines(
        includeSavedTerminals ? lost : { ...lost, savedTerminals: 0 },
        t
      ).join(SEPARATOR)
    }
  )
  return joined ? joined.split(SEPARATOR) : []
}
