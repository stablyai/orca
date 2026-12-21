import { createHash } from 'node:crypto'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { RuntimeClientError } from '../../runtime/connection/types'

function invalid(reason: string): never {
  throw new RuntimeClientError('invalid_argument', `${reason} No report sent.`)
}

// Read on the reporting CLI's host only. Never ask the runtime to read a path supplied by mail.
export async function reviewFilesDigest(cwd: string, csv: string): Promise<string> {
  const paths = csv
    .split(',')
    .map((item) => item.trim())
    .sort()
  if (paths.length > 256 || new Set(paths).size !== paths.length) {
    invalid('Supply at most 256 distinct review files.')
  }
  let remaining = 32 * 1024 * 1024
  const manifest = createHash('sha256')
  for (const name of paths) {
    const parts = name.split('/')
    if (/[\\:\p{Cc}]/u.test(name) || parts.some((p) => !p || p === '.' || p === '..')) {
      invalid('Use relative paths separated by / in --review-files.')
    }
    let path = cwd
    for (const part of parts) {
      path = join(path, part)
      if ((await lstat(path)).isSymbolicLink()) {
        invalid('Review files cannot traverse symbolic links.')
      }
    }
    if (!(await lstat(path)).isFile()) {
      invalid('Review files must be regular files.')
    }
    const file = await open(path, 'r')
    try {
      const before = await file.stat()
      if (!before.isFile() || before.size > remaining) {
        invalid('Supply regular files totaling at most 32 MiB.')
      }
      const bytes = Buffer.alloc(before.size + 1)
      let size = 0
      while (size < bytes.length) {
        const { bytesRead } = await file.read(bytes, size, bytes.length - size, size)
        if (!bytesRead) {
          break
        }
        size += bytesRead
      }
      const after = await file.stat()
      if (size !== before.size || after.size !== size || before.ctimeMs !== after.ctimeMs) {
        invalid('A review file changed while reading.')
      }
      remaining -= size
      const hash = createHash('sha256').update(bytes.subarray(0, size)).digest('hex')
      manifest.update(`${JSON.stringify([name, before.mode & 0o111, hash])}\n`)
    } finally {
      await file.close()
    }
  }
  return manifest.digest('hex')
}
