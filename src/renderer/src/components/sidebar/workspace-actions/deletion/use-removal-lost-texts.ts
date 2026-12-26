import { useEffect, useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store'
import {
  removedTwinEntityIds,
  type RemovedTwinEntityIds
} from '@/store/repos/removed-twin-entity-ids'
import type { WorktreePurgeTarget } from '@/store/slices/worktrees/teardown/worktree-purge-target'
import {
  collectRemovalLostTexts,
  removalLostTextLines,
  type RemovedProject
} from './removal-lost-texts'

// One string keeps the selector's result comparable; no file name holds a NUL.
const SEPARATOR = '\u0000'

/** Tabs a project removal closes in workspaces another host keeps. */
export function useRemovedTwinEntityIds(
  targets: readonly WorktreePurgeTarget[]
): RemovedTwinEntityIds {
  // As one string, so writes that move no tab between hosts render nothing.
  // oxlint-disable-next-line app-store-performance/no-whole-hot-map-selector -- The removal's own rule reads the whole state; closed dialogs pass no targets.
  const json = useAppStore((s) => JSON.stringify(removedTwinEntityIds(s, targets)))
  return useMemo(() => JSON.parse(json), [json])
}

/** What a removal dialog says goes besides unsaved open files; no lines when there is none. */
export function useRemovalLostTextLines(
  targets: readonly WorktreePurgeTarget[],
  projects?: readonly RemovedProject[],
  removedTwinIds?: RemovedTwinEntityIds
): readonly string[] {
  const t = useTranslate()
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
    (s) =>
      removalLostTextLines(collectRemovalLostTexts(s, targets, projects, removedTwinIds), t).join(
        SEPARATOR
      )
  )
  return joined ? joined.split(SEPARATOR) : []
}
