import { constants } from 'node:fs'
import { fileStatSignature } from '../filesystem/file-stat-signature'
import { lstat, open, realpath } from 'node:fs/promises'
import { relative, isAbsolute } from 'node:path'
import { readNodeFileHandleWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { MAX_ORCA_YAML_BYTES } from '#shared/workspace-setup/orca-yaml-file-limit'

export async function readContainedPipeline(
  path: string,
  checkout: string,
  directory: string,
  name: string
): Promise<string> {
  const validate = (resolved: string): void => {
    const delta = relative(checkout, resolved)
    if (
      relative(directory, resolved) !== name ||
      isAbsolute(delta) ||
      delta === '..' ||
      delta.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)
    ) {
      throw new Error('Pipeline file must stay inside .orca/pipelines')
    }
  }
  const before = await lstat(path, { bigint: true })
  if (!before.isFile()) {
    throw new Error('Pipeline must be a regular file without a symlink')
  }
  const resolved = await realpath(path)
  validate(resolved)
  const handle = await open(
    resolved,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (process.platform === 'win32' ? 0 : constants.O_NONBLOCK)
  )
  try {
    const opened = await handle.stat({ bigint: true })
    const current = await lstat(resolved, { bigint: true })
    validate(await realpath(resolved))
    if (
      !opened.isFile() ||
      !current.isFile() ||
      fileStatSignature(opened) !== fileStatSignature(before) ||
      fileStatSignature(opened) !== fileStatSignature(current)
    ) {
      throw new Error('Pipeline file changed during discovery')
    }
    const { buffer } = await readNodeFileHandleWithinLimit(handle, MAX_ORCA_YAML_BYTES, {
      regularFileOnly: true
    })
    if (fileStatSignature(await handle.stat({ bigint: true })) !== fileStatSignature(opened)) {
      throw new Error('Pipeline file changed during discovery')
    }
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer)
  } finally {
    await handle.close()
  }
}
