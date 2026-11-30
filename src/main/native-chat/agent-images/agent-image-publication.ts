import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { renameFileWithWindowsRetryAsync } from '../../../shared/file-write/windows-retry-file-operations'

/** The host owns publication so terminating a decoder cannot abandon its staging file. */
export async function publishAgentImage(
  result: { path: string; bytes: Uint8Array },
  signal?: AbortSignal
): Promise<string> {
  signal?.throwIfAborted()
  const directory = dirname(result.path)
  await mkdir(directory, { recursive: true })
  const staging = join(directory, `${randomUUID()}.part`)
  try {
    await writeFile(staging, result.bytes, { flag: 'wx', signal })
    signal?.throwIfAborted()
    await renameFileWithWindowsRetryAsync(staging, result.path, () => signal?.aborted !== true)
    signal?.throwIfAborted()
  } finally {
    await rm(staging, { force: true })
  }
  return result.path
}
