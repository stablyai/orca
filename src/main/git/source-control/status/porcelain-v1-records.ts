export type PorcelainV1Record = {
  xy: string
  path: string
}

/** A porcelain v1 -z rename or copy has a second NUL field, the original path without a status. */
export function forEachPorcelainV1Record(
  stdout: string,
  visit: (entry: string, originalPath?: string) => void
): void {
  const fields = stdout.split('\0')
  for (let index = 0; index < fields.length; index++) {
    const entry = fields[index]
    if (!entry) {
      continue
    }
    const paired =
      entry.length >= 4 &&
      entry[2] === ' ' &&
      (entry[0] === 'R' || entry[0] === 'C' || entry[1] === 'R' || entry[1] === 'C')
    visit(entry, paired ? fields[++index] : undefined)
  }
}

export function parsePorcelainV1Records(stdout: string): PorcelainV1Record[] {
  const records: PorcelainV1Record[] = []
  forEachPorcelainV1Record(stdout, (entry) => {
    if (entry.length >= 4) {
      records.push({ xy: entry.slice(0, 2), path: entry.slice(3) })
    }
  })
  return records
}
