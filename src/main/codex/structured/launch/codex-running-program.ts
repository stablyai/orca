import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { getProcessTableIndex } from '../../../../shared/process-observation/tables/process-table-index'
import { getFreshProcessTableSnapshot } from '../../../../shared/process-observation/tables/process-table-snapshot-reader'
import { readExecutablePath } from '../../../../shared/terminal/pty/native-process/shell-process-readiness'
import { CODEX_NATIVE_BASENAME } from './codex-cli-static-wrappers'

export type CodexProgramWatch = { ready: Promise<void>; isGone: () => Promise<boolean> }

const isGone = (path: string): Promise<boolean> =>
  stat(path).then(
    () => false,
    (error: NodeJS.ErrnoException) => error.code === 'ENOENT'
  )

/** Watches the native Codex app-server at or below `pid` in the background; `isGone` never waits. */
export function watchCodexProgram(pid: number | undefined): CodexProgramWatch | undefined {
  if (pid === undefined || process.platform === 'win32') {
    return undefined
  }
  let check: (() => Promise<boolean>) | undefined
  const ready = getFreshProcessTableSnapshot().then(
    async (rows) => {
      const index = getProcessTableIndex(rows)
      const seen = new Set([pid])
      const root = index.byPid.get(pid)
      for (let level = root ? [root] : []; level.length > 0;) {
        const found: (readonly [string, boolean])[] = []
        for (const row of level.filter((r) => /\sapp-server(?:\s|$)/.test(r.command.trim()))) {
          const link = await readExecutablePath(row.pid).catch(() => null)
          const path = process.platform === 'linux' ? link?.replace(/ \(deleted\)$/, '') : link
          if (path && CODEX_NATIVE_BASENAME.test(basename(path))) {
            found.push([path, path !== link])
          }
        }
        if (found.length > 0) {
          const [path, deleted] = found.length === 1 ? found[0] : []
          // Missing without Linux's mark: the path belongs to a container.
          if (path && (deleted || (await stat(path).catch(() => null)))) {
            check = deleted ? async () => true : () => isGone(path)
          }
          return
        }
        level = level.flatMap((r) =>
          (index.childrenByPpid.get(r.pid) ?? []).filter(
            (c) => !seen.has(c.pid) && Boolean(seen.add(c.pid))
          )
        )
      }
    },
    () => undefined
  )
  return { ready, isGone: () => check?.() ?? Promise.resolve(false) }
}
