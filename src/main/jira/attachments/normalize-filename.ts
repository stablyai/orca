/** Alt text and attachment names can spell one filename in NFD and NFC, so compare folded forms. */
export function normalizeJiraAttachmentFilename(filename: string): string {
  return filename.trim().normalize('NFC').toLowerCase()
}

export function groupJiraAttachmentsByFilename<T extends { filename: string }>(
  attachments: readonly T[]
): Map<string, T[]> {
  const byFilename = new Map<string, T[]>()
  for (const attachment of attachments) {
    const key = normalizeJiraAttachmentFilename(attachment.filename)
    const group = byFilename.get(key)
    if (group) {
      group.push(attachment)
    } else {
      byFilename.set(key, [attachment])
    }
  }
  return byFilename
}

/** Prefer the exact spelling: NFC and NFD twins can both be attached to one issue. */
export function pickFromSameNameGroup<T extends { filename: string }>(
  group: readonly T[],
  filename: string
): T | undefined {
  const spelling = filename.trim().toLowerCase()
  return group.find((candidate) => candidate.filename.trim().toLowerCase() === spelling) ?? group[0]
}
