// A notice naming one file: its row shortens that name, never the words around it, to stay on one line.
export type NativeChatNoticeFileParts = { before: string; name: string; after: string }

// Interpolated in place of the name to find its slot, whatever the name or the words around it are.
const NAME_SLOT = '\u0000name\u0000'
const partsByNotice = new Map<string, NativeChatNoticeFileParts>()
// Few notices show at once; older ones fall out first.
const KEPT_NOTICES = 32

/**
 * `sentence` with `name` in its slot, remembered with the words before and after that slot. A sentence
 * whose translation drops the slot or repeats it is plain text: nothing in it is shortened.
 */
export function nativeChatNoticeNamingFile(
  sentence: (name: string) => string,
  name: string
): string {
  const [before, after, ...extra] = sentence(NAME_SLOT).split(NAME_SLOT)
  if (after === undefined || extra.length > 0 || name === '') {
    return sentence(name)
  }
  const text = before + name + after
  partsByNotice.delete(text)
  partsByNotice.set(text, { before, name, after })
  for (const oldest of partsByNotice.keys()) {
    if (partsByNotice.size <= KEPT_NOTICES) {
      break
    }
    partsByNotice.delete(oldest)
  }
  return text
}

/** The words around the file a notice names, when it was built to shorten it. */
export function nativeChatNoticeFileParts(text: string): NativeChatNoticeFileParts | undefined {
  return partsByNotice.get(text)
}
