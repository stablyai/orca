import type { EditorGet, EditorSet } from '../types/editor-set-get'
import type { EditorSlice } from '../types/editor-slice'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { withPreviewEnded } from '../../tabs/tab-preview-flag'
import { previewEditorTabsOf } from '../tabs/editor-tab-layout-owner'
import {
  endsPreviewHere,
  promotePreviewTabsThroughLayoutOwner
} from '../../tabs/preview-tab-promotion'
import { replaceTabBuckets } from '../../../record-transitions/keyed-record-transitions'
import {
  afterPendingEntityTabs,
  hasPendingEntityTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'

export function createMarkdownPreviewTabActions(
  set: EditorSet,
  get: EditorGet
): Pick<EditorSlice, 'makePreviewFilePermanent' | 'pinFile'> {
  return {
    makePreviewFilePermanent: (fileId, tabId) => {
      const promoted: Tab[] = []
      set((s) => {
        promoted.push(...previewEditorTabsOf(s.unifiedTabsByWorktree, fileId, tabId))

        let changed = false
        const openFiles = s.openFiles.map((file) => {
          if (file.id !== fileId || !file.isPreview) {
            return file
          }
          changed = true
          return { ...file, isPreview: undefined }
        })
        const replacements: [string, Tab[]][] = []
        for (const [worktreeId, tabs] of Object.entries(s.unifiedTabsByWorktree ?? {})) {
          let bucketChanged = false
          const nextTabs = tabs.map((tab) => {
            if (tab.entityId !== fileId || (tabId && tab.id !== tabId) || !tab.isPreview) {
              return tab
            }
            // Main's frame ends a preview main owns.
            if (!endsPreviewHere(s, worktreeId)) {
              return tab
            }
            bucketChanged = true
            return withPreviewEnded(tab)
          })
          if (bucketChanged) {
            changed = true
            replacements.push([worktreeId, nextTabs])
          }
        }
        const unifiedTabsByWorktree =
          replacements.length > 0
            ? replaceTabBuckets(s.unifiedTabsByWorktree ?? {}, replacements)
            : s.unifiedTabsByWorktree
        return changed ? { openFiles, unifiedTabsByWorktree } : s
      })
      // Main makes the preview tabs the user kept permanent.
      if (promoted.length > 0) {
        promotePreviewTabsThroughLayoutOwner(get(), set, promoted)
      }
      // A double click keeps a preview main has yet to draw, once its frame does.
      const worktreeId = get().openFiles.find((file) => file.id === fileId)?.worktreeId
      if (worktreeId && hasPendingEntityTab(worktreeId, fileId)) {
        // Tabs asked for above are not asked again, even after main answered (or refused) them.
        const asked = new Set(promoted.map((tab) => tab.id))
        afterPendingEntityTabs(worktreeId, fileId, () =>
          promotePreviewTabsThroughLayoutOwner(
            get(),
            set,
            previewEditorTabsOf(get().unifiedTabsByWorktree, fileId, tabId).filter(
              (tab) => !asked.has(tab.id)
            )
          )
        )
      }
    },

    pinFile: (fileId, tabId) => {
      get().makePreviewFilePermanent(fileId, tabId)
      const state = get()
      for (const tabs of Object.values(state.unifiedTabsByWorktree ?? {})) {
        for (const item of tabs) {
          if (item.entityId === fileId && (!tabId || item.id === tabId)) {
            state.pinTab?.(item.id)
          }
        }
      }
    }
  }
}
