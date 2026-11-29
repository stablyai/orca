// A notice naming one file: its row shortens that name, never the action around it, to stay on one line.
const fileByNotice = new Map<string, string>()
// Few notices show at once; older ones fall out first.
const KEPT_NOTICES = 32

/** `text`, remembered as naming `file`, which it contains once. */
export function nativeChatNoticeNamingFile(text: string, file: string): string {
  fileByNotice.delete(text)
  fileByNotice.set(text, file)
  for (const oldest of fileByNotice.keys()) {
    if (fileByNotice.size <= KEPT_NOTICES) {
      break
    }
    fileByNotice.delete(oldest)
  }
  return text
}

/** The file a notice names, when it was built to shorten it. */
export function nativeChatNoticeFileName(text: string): string | undefined {
  const file = fileByNotice.get(text)
  return file && text.includes(file) ? file : undefined
}
