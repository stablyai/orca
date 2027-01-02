import { hasUnsavedEdit } from '@/components/editor/combined-diff/load-sections/combined-diff-section-load-state'
import {
  replaceCombinedDiffSection,
  unsavedCombinedDiffSections
} from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'
import {
  diffSectionSavedContent,
  type DiffSection
} from '@/components/editor/diff/sections/diff-section-types'
import { joinGitFilePath } from '@/lib/path'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'

export type TypedText = {
  readonly text: string
  /** The version of the file that it is based on. */
  readonly diskSignature: string | undefined
  clear: () => void
  /** False when its place was edited, saved or closed since. */
  giveBack: () => boolean
}

/** A place for text typed in a diff: a diff of its own, or one file in View all. */
export type TypedTextPlace = {
  /** The document it is shown in, which also names the host. */
  readonly diff: OpenFile
  readonly file: Pick<OpenFile, 'filePath' | 'relativePath' | 'language'>
  /** Undefined without unsaved text. */
  read: () => TypedText | undefined
}

export function diffTextPlace(diff: OpenFile): TypedTextPlace {
  const live = (): OpenFile | undefined =>
    useAppStore.getState().openFiles.find((file) => file.id === diff.id)
  return {
    diff,
    file: diff,
    read: () => {
      const text = useAppStore.getState().editorDrafts[diff.id]
      if (text === undefined) {
        return undefined
      }
      // A save that just ended has moved the baseline.
      const { lastKnownDiskSignature: diskSignature } = live() ?? diff
      return {
        text,
        diskSignature,
        clear: () => {
          const state = useAppStore.getState()
          state.clearEditorDraft(diff.id)
          state.markFileDirty(diff.id, false)
        },
        giveBack: () => {
          const state = useAppStore.getState()
          const current = live()
          if (
            state.editorDrafts[diff.id] !== undefined ||
            !current ||
            current.lastKnownDiskSignature !== diskSignature
          ) {
            return false
          }
          state.setEditorDraft(diff.id, text)
          state.markFileDirty(diff.id, true)
          return true
        }
      }
    }
  }
}

function unsavedSections(tabId: string): DiffSection[] {
  return unsavedCombinedDiffSections().flatMap((entry) =>
    entry.tabId === tabId ? entry.section : []
  )
}

export function hasUnsavedViewAllText(tabId: string): boolean {
  return unsavedSections(tabId).length > 0
}

/** One place for each file with unsaved text in the View all of this tab. */
export function viewAllTextPlaces(diff: OpenFile, tabId: string): TypedTextPlace[] {
  return unsavedSections(tabId).map(({ key, path }) => ({
    diff,
    file: {
      filePath: joinGitFilePath(diff.filePath, path),
      relativePath: path,
      language: detectLanguage(path)
    },
    read: () => {
      const typed = unsavedSections(tabId).find((section) => section.key === key)
      return (
        typed && {
          text: typed.modifiedContent,
          diskSignature: sectionDiskSignature(typed),
          clear: () => {
            replaceCombinedDiffSection(tabId, key, (section) => ({
              ...section,
              // A save still running must not touch the section once its text was handed over.
              operation: section.operation && { ...section.operation },
              modifiedContent: diffSectionSavedContent(section),
              bom: undefined,
              dirty: false,
              saveConflict: undefined
            }))
          },
          giveBack: () =>
            replaceCombinedDiffSection(tabId, key, (section) =>
              hasUnsavedEdit(section) ? undefined : typed
            )
        }
      )
    }
  }))
}

function sectionDiskSignature(section: DiffSection): string {
  const { diffResult } = section
  const readSignature =
    diffResult?.kind === 'text' && !diffResult.modifiedHasUtf16Bom
      ? diffResult.modifiedUtf8DiskSignature
      : undefined
  return readSignature ?? getDiskBaselineSignature(diffSectionSavedContent(section))
}
