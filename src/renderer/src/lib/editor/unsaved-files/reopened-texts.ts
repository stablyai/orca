import { holdsText } from '@/lib/workspace/persistence/stranded-editor-drafts'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'

// Apart from the report, which imports the store: store slices read this.

/** Texts whose new files are open but not known to be saved yet. */
let awaitingSave: readonly PersistedOpenFile[] = []

/** Texts a notice's Reopen is creating files for right now. */
let beingReopened: readonly PersistedOpenFile[] = []

export function awaitSaveOfTexts(texts: readonly PersistedOpenFile[]): void {
  awaitingSave = [...awaitingSave, ...texts]
}

export function settleSaveOfTexts(saved: ReadonlySet<PersistedOpenFile>): void {
  awaitingSave = awaitingSave.filter((text) => !saved.has(text))
}

/** Until the returned release, a workspace that comes back does not open these texts as well. */
export function holdTextsBeingReopened(texts: readonly PersistedOpenFile[]): () => void {
  beingReopened = [...beingReopened, ...texts]
  return () => {
    beingReopened = beingReopened.filter((text) => !texts.includes(text))
  }
}

/** The text has, or is getting, a file of its own, so it must not open again. */
export function isReopened(draft: PersistedOpenFile): boolean {
  return holdsText(new Set([...awaitingSave, ...beingReopened]), draft)
}
