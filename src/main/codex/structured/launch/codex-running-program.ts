import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import {
  collectDescendantsFromIndex,
  getProcessTableIndex
} from '../../../../shared/process-observation/tables/process-table-index'
import { getFreshProcessTableSnapshot } from '../../../../shared/process-observation/tables/process-table-snapshot-reader'
import { readExecutablePath } from '../../../../shared/terminal/pty/native-process/shell-process-readiness'
import { CODEX_NATIVE_BASENAME } from './codex-cli-static-wrappers'

const identify = (path: string): Promise<string | null> =>
  stat(path).then(
    ({ ino, size, mtimeMs }) => [ino, size, mtimeMs].join(':'),
    (error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? 'gone' : null)
  )

/** Finds the native Codex at or below `pid`; the returned check tells whether its file was replaced. */
export async function watchCodexProgram(
  pid: number
): Promise<(() => Promise<boolean>) | undefined> {
  const snapshot = await getFreshProcessTableSnapshot().catch(() => null)
  if (!snapshot) {
    return undefined
  }
  const index = getProcessTableIndex(snapshot)
  const below = collectDescendantsFromIndex(index, pid).sort((a, b) => a.depth - b.depth)
  for (const candidate of [{ pid }, ...below]) {
    const link = await readExecutablePath(candidate.pid).catch(() => null)
    const path = link?.replace(/ \(deleted\)$/, '')
    if (path && CODEX_NATIVE_BASENAME.test(basename(path))) {
      const launched = path === link ? await identify(path) : 'deleted'
      // Missing without Linux's mark: the path belongs to a container.
      return launched === null || launched === 'gone'
        ? undefined
        : async () => ![null, launched].includes(await identify(path))
    }
  }
  return undefined
}
