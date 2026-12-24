import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'

function stagingPrefix(target: string): string {
  return posix.join(posix.dirname(target), `.${posix.basename(target)}.`)
}

/** A temp file beside `target`; the name ties it to `target` so the WSL bridge can admit only that pair. */
export function remoteStagingPath(target: string): string {
  return `${stagingPrefix(target)}${Date.now()}-${randomUUID()}.tmp`
}

export function isRemoteStagingPathFor(path: string, target: string): boolean {
  const prefix = stagingPrefix(target)
  return path.startsWith(prefix) && /^\d+-[0-9a-f-]{36}\.tmp$/.test(path.slice(prefix.length))
}
