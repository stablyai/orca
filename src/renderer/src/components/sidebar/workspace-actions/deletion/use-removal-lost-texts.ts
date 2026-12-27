import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { WorktreePurgeTarget } from '@/store/slices/worktrees/teardown/worktree-purge-target'
import {
  collectRemovalLostTexts,
  removalLostTextLines,
  type RemovedProject
} from './removal-lost-texts'

// One string keeps the selector's result comparable; no file name holds a NUL.
const SEPARATOR = '\u0000'

/** What a removal dialog says goes besides unsaved open files; no lines when there is none. */
export function useRemovalLostTextLines(
  targets: readonly WorktreePurgeTarget[],
  project: RemovedProject | null = null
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
    (s) => removalLostTextLines(collectRemovalLostTexts(s, targets, project), t).join(SEPARATOR)
  )
  return joined ? joined.split(SEPARATOR) : []
}
