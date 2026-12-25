import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

/** Ardia keeps its own profile names beside the Chromium root; Local State only has "Person 1". */
export async function readArdiaProfileNames(
  browserRoot: string
): Promise<ReadonlyMap<string, string>> {
  const names = new Map<string, string>()
  try {
    const session: unknown = JSON.parse(
      await readFile(join(browserRoot, '..', 'session.json'), 'utf-8')
    )
    const profiles = isPlainRecord(session) ? session.profiles : null
    if (!isPlainRecord(profiles)) {
      return names
    }
    for (const [id, profile] of Object.entries(profiles)) {
      const name =
        isPlainRecord(profile) && typeof profile.name === 'string' ? profile.name.trim() : ''
      if (name) {
        names.set(id === 'default' ? 'Default' : `Profile ${id}`, name)
      }
    }
  } catch {
    // Without Ardia's file, the Local State names still identify each folder.
  }
  return names
}
