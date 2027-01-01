import { createHash, randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { nodeFileContentsEqual } from '#shared/file-content/node-file-content-equality'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'

/** On Windows, ZCode's catalog directory watcher hangs under Program Files, so give it a user-writable copy. */
export async function writableZcodeCatalogPath(
  source: { path: string; contents: Buffer },
  env: Record<string, string>
): Promise<string> {
  if (process.platform !== 'win32') {
    return source.path
  }
  const home = env.USERPROFILE?.trim() || homedir()
  const sourceKey = createHash('sha256').update(source.path).digest('hex').slice(0, 16)
  const destination = join(
    home,
    '.zcode',
    'v2',
    'orca',
    `${basename(source.path, '.json')}-${sourceKey}.json`
  )
  const isCopied = () => nodeFileContentsEqual(destination, source.contents).catch(() => false)
  // Running ZCode processes watch the copy, so leave an identical one untouched.
  if (await isCopied()) {
    return destination
  }
  const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`
  try {
    await mkdir(dirname(destination), { recursive: true })
    await writeFile(temporary, source.contents)
    // Another launch may publish the same bytes while this rename waits for a lock.
    await renameFileWithWindowsRetryAsync(temporary, destination, async () => !(await isCopied()))
    return destination
  } catch {
    return (await isCopied()) ? destination : source.path
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}
