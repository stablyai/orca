import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DocPreviewReadOutcome } from '../doc-preview-file-reader'

/** Stands in for the owning server's read, which would need a paired runtime. */
export async function readDocPreviewFile(
  grant: { root: string },
  relativePath: string
): Promise<DocPreviewReadOutcome> {
  return {
    ok: true,
    bytes: await readFile(join(grant.root, relativePath)),
    contentType: relativePath.endsWith('.js')
      ? 'text/javascript; charset=utf-8'
      : 'text/html; charset=utf-8'
  }
}
