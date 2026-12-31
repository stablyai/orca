import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ORCAD_VERSION,
  ORCAD_VERSION_FILENAME
} from '#shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { installSiblingDir } from '#shared/runtime/install-sibling-require'

/** Reads the staged `.version` file beside this installation, falling back to the compiled version constant. */
export async function readOrcadCliVersion(fallbackDir: string): Promise<string> {
  try {
    const raw = (
      await readFile(join(installSiblingDir(fallbackDir), ORCAD_VERSION_FILENAME), 'utf8')
    ).trim()
    if (raw) {
      return raw
    }
  } catch {
    // Fall back to the compiled version constant when `.version` is absent (dev runs).
  }
  return ORCAD_VERSION
}
