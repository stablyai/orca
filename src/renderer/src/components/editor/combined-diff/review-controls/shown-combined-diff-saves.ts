import type { OpenFile } from '@/store/slices/editor/types/open-file'

/** Saves the unsaved sections of these files; rejects if one could not be saved. */
type SaveSections = (paths: ReadonlySet<string>, onSave?: (path: string) => void) => Promise<void>

/** Combined diffs on screen. Text typed in them is in no open file, so Stage saves it through these. */
export const shownCombinedDiffSaves = new Map<SaveSections, OpenFile>()
