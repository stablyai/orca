// How an update's custom editors reach further than the installed ones, for the update review.

type EditorReach = {
  id?: string
  extensions?: readonly string[]
  filenames?: readonly string[]
  priority?: string
  contentKind?: string
}
export type EditorManifest = { contributes: { customEditors?: readonly EditorReach[] } }

type FileSelector = { key: string; label: string }

// Why keyed by field like main: `.env` as a name and as an extension match different files.
const selectorsOf = (editor: EditorReach): FileSelector[] =>
  (['extensions', 'filenames'] as const).flatMap((field) =>
    (Array.isArray(editor[field]) ? (editor[field] ?? []) : []).map((value) => ({
      key: `${field}:${String(value).toLowerCase()}`,
      label: String(value)
    }))
  )

// Why typeof like main: anything but a set string reads as the `text` default.
const contentKindOf = (editor: EditorReach): string =>
  typeof editor.contentKind === 'string' ? editor.contentKind : 'text'

/**
 * How the update's editors reach further than the installed ones, per editor id as main compares
 * them: file types no installed editor opened, file types an editor now opens by default, content
 * kinds an editor switched to over files it already opened (or `bytes` over files only a text
 * editor opened), and whether file reach changed in a way none of those name (a new id over held
 * files, an editor without an id).
 */
export function editorGrowth(
  installed: EditorManifest | null | undefined,
  next: EditorManifest
): { files: string[]; defaults: string[]; contentKinds: string[]; other: boolean } {
  const held = installed?.contributes.customEditors ?? []
  const heldKeys = new Set(held.flatMap(selectorsOf).map((selector) => selector.key))
  const nonBytesKeys = new Set(
    held
      .filter((editor) => contentKindOf(editor) !== 'bytes')
      .flatMap(selectorsOf)
      .map((selector) => selector.key)
  )
  const files: string[] = []
  const defaults: string[] = []
  const contentKinds: string[] = []
  let other = false
  for (const editor of next.contributes.customEditors ?? []) {
    const before =
      typeof editor.id === 'string'
        ? held.find((candidate) => candidate.id === editor.id)
        : undefined
    if (typeof editor.id !== 'string') {
      other = true
    }
    const beforeKeys = new Set((before ? selectorsOf(before) : []).map((selector) => selector.key))
    const selectors = selectorsOf(editor)
    const added = selectors.filter((selector) => !beforeKeys.has(selector.key))
    const unheld = added.filter((selector) => !heldKeys.has(selector.key))
    files.push(...unheld.map((selector) => selector.label))
    if (added.length > unheld.length) {
      other = true
    }
    // Why: a bytes editor taking files a text editor opened reads them raw, whatever its id.
    if (
      contentKindOf(editor) === 'bytes' &&
      added.some((selector) => nonBytesKeys.has(selector.key))
    ) {
      contentKinds.push('bytes')
    }
    if (before) {
      if (editor.priority !== 'option' && before.priority === 'option') {
        defaults.push(
          ...selectors
            .filter((selector) => beforeKeys.has(selector.key))
            .map((selector) => selector.label)
        )
      }
      if (contentKindOf(editor) !== contentKindOf(before)) {
        contentKinds.push(contentKindOf(editor))
      }
    }
  }
  const unique = (list: string[]): string[] => {
    const seen = new Set<string>()
    return list.filter((file) => !seen.has(file.toLowerCase()) && seen.add(file.toLowerCase()))
  }
  return {
    files: unique(files),
    defaults: unique(defaults),
    contentKinds: unique(contentKinds),
    other
  }
}
