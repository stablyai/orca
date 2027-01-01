import { getDiffContentSignature } from '../sections/diff-content-signature'

type ShownDiff = { modifiedContent: string; modifiedModelKey?: string }

/**
 * Names the model for a diff's incoming working-tree text. A new name swaps the model, which sends the
 * next key to the top of the file and drops undo, so the tab's own save keeps the one it has.
 */
export function nextModifiedModelKey(
  shown: ShownDiff | undefined,
  incoming: string,
  isOwnSave = false
): string {
  const current = shown?.modifiedModelKey
  if (current !== undefined && (isOwnSave || shown?.modifiedContent === incoming)) {
    return current
  }
  const key = getDiffContentSignature(incoming)
  // An outside change back to the text from before a save must still swap.
  return key === current ? `${key}:restored` : key
}
