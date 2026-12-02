// Removing agent temp folders, including trees a tool left read-only.
import { randomUUID } from 'node:crypto'
import { chmod, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'

/** Makes a tree its owner left read-only (an extracted module cache) writable, so it can go. */
async function makeWritable(path: string): Promise<void> {
  await chmod(path, 0o700)
  const entries = await readdir(path, { withFileTypes: true })
  // One directory at a time, so a deep tree never opens a promise per folder at once.
  for (const entry of entries) {
    if (entry.isDirectory()) {
      await makeWritable(join(path, entry.name)).catch(() => undefined)
    }
  }
}

const removeTree = (path: string) => rm(path, { recursive: true, force: true })

export function removeFolder(path: string, logger?: StructuredAgentSessionLogger): Promise<void> {
  return removeTree(path)
    .catch(() => makeWritable(path).then(() => removeTree(path)))
    .catch((error: unknown) =>
      logger?.warn('ACP agent temp folder not removed', { scope: 'acp-temp', path, error })
    )
}

/** Empties `path` away; a tree its own user can't delete (a tool's) is set aside under
 *  `leftoverPrefix`, so it never blocks the folder, and a later sweep tries it again. */
export async function emptyOrSetAside(path: string, leftoverPrefix: string): Promise<void> {
  await removeTree(path)
    .catch(() => makeWritable(path).then(() => removeTree(path)))
    .catch(() => rename(path, join(dirname(path), `${leftoverPrefix}stale-${randomUUID()}`)))
}
