/**
 * macOS checkpoints filenames in NFD (decomposed) while Jira attachments are
 * usually NFC (composed), so `cafe\u0301.png` and `caf\u00e9.png` are the same
 * file spelled differently. Compare folded forms, never raw spellings.
 */
export function normalizeJiraAttachmentFilename(filename: string): string {
  return filename.trim().normalize('NFC').toLowerCase()
}
