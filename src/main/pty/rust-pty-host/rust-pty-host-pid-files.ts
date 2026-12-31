import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isRecord } from '#shared/validation/record'

export const TERMINAL_HOST_PID_FILE_RE = /^pty-host-v\d+\.pid$/

/** Returns all detached terminal host PIDs recorded in `runtimeDir`, or `null` if any record is unreadable. */
export async function readDetachedTerminalHostPids(runtimeDir: string): Promise<number[] | null> {
  let entries: string[]
  try {
    entries = await readdir(runtimeDir)
  } catch (error) {
    return isRecord(error) && error.code === 'ENOENT' ? [] : null
  }
  const pids: number[] = []
  for (const name of entries) {
    if (!TERMINAL_HOST_PID_FILE_RE.test(name)) {
      continue
    }
    try {
      const parsed: unknown = JSON.parse(await readFile(join(runtimeDir, name), 'utf8'))
      if (
        !isRecord(parsed) ||
        typeof parsed.pid !== 'number' ||
        !Number.isSafeInteger(parsed.pid) ||
        parsed.pid <= 0
      ) {
        return null
      }
      pids.push(parsed.pid)
    } catch (error) {
      if (!isRecord(error) || error.code !== 'ENOENT') {
        return null
      }
    }
  }
  return pids
}
