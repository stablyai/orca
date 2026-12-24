/** Alt text and attachment names can spell one filename in NFD and NFC, so compare folded forms. */
export function normalizeJiraAttachmentFilename(filename: string): string {
  return filename.trim().normalize('NFC').toLowerCase()
}

/** Prefer the exact spelling: NFC and NFD twins can both be attached to one issue. */
export function findJiraAttachmentByFilename<T extends { filename: string }>(
  candidates: readonly T[],
  filename: string
): T | undefined {
  const spelling = filename.trim().toLowerCase()
  const folded = normalizeJiraAttachmentFilename(filename)
  return (
    candidates.find((candidate) => candidate.filename.trim().toLowerCase() === spelling) ??
    candidates.find((candidate) => normalizeJiraAttachmentFilename(candidate.filename) === folded)
  )
}
