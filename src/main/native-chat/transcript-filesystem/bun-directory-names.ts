import { runProcess } from '@orca/process-host'
import { basename } from 'node:path'
import { startRustSidecarProbe } from '../../ipc/filesystem/watcher-process/child-lifecycle/rust-sidecar-discovery'

/** Bun 1.4 materializes the entire directory on the first Dir.read(). */
export async function boundedBunDirectoryTree(
  path: string,
  limit: number,
  scope: 'directory' | 'tree',
  signal?: AbortSignal
): Promise<Map<number, Map<string, number>> | null | undefined> {
  const helper = process.env.ORCA_SIDECAR_BIN || (await startRustSidecarProbe())
  if (!helper) {
    return undefined
  }
  const result = await runProcess({
    program: helper,
    args: ['bounded-directory-names', String(limit), path, scope],
    maxOutputBytes: Math.max(4096, 2 + limit * (6 * 255 + 16)),
    killOnOutputLimit: true,
    signal
  })
  signal?.throwIfAborted()
  if (result.code !== 0 || result.outputTruncated) {
    const sourceErrors: Record<number, string> = { 2: 'ENOENT', 3: 'EACCES', 4: 'ENOTDIR' }
    throw Object.assign(
      new Error(result.stderr || 'Could not enumerate the Vibe history directory'),
      {
        path,
        code: sourceErrors[result.code ?? -1] ?? 'EIO'
      }
    )
  }
  const rows: unknown = JSON.parse(result.stdout)
  if (rows === null) {
    return null
  }
  const invalid = () => new Error('Invalid bounded directory listing from Orca sidecar')
  if (!Array.isArray(rows) || rows.length > limit) {
    throw invalid()
  }
  const directories = new Map<number, Map<string, number>>()
  let index = 0
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 2) {
      throw invalid()
    }
    const [parent, name] = row
    if (
      !Number.isSafeInteger(parent) ||
      parent < 0 ||
      parent > index ||
      (scope === 'directory' && parent !== 0) ||
      typeof name !== 'string' ||
      !name ||
      name === '.' ||
      name === '..' ||
      basename(name) !== name ||
      name.includes('\0')
    ) {
      throw invalid()
    }
    let children = directories.get(parent)
    if (!children) {
      children = new Map()
      directories.set(parent, children)
    }
    if (children.has(name)) {
      throw invalid()
    }
    children.set(name, ++index)
  }
  return directories
}
