/** Alt text and attachment names can spell one filename in NFD and NFC, so compare folded forms. */
export function normalizeJiraAttachmentFilename(filename: string): string {
  return filename.trim().normalize('NFC').toLowerCase()
}
