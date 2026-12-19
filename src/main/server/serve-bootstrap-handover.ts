import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

/** HA only: the file the supervisor rewrites after each hand-over, naming the sha256 of every
 *  user-data file the next leader would restore ({ files: { "<path>": "<hex>" } }). */
export const HA_HANDOVER_FILE_ENV = 'ORCA_HA_HANDOVER_FILE'

const POLL_MS = 200

async function handedOverHash(file: string, path: string): Promise<string | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || !('files' in parsed)) {
      return null
    }
    const { files } = parsed
    if (!files || typeof files !== 'object') {
      return null
    }
    const hash = Object.entries(files).find(([name]) => name === path)?.[1]
    return typeof hash === 'string' ? hash : null
  } catch {
    return null
  }
}

/** True once the next leader would restore `path` with exactly `content`; false at the deadline. */
export async function waitForHandover(
  file: string,
  path: string,
  content: string,
  timeoutMs = 3_000
): Promise<boolean> {
  const want = createHash('sha256').update(content).digest('hex')
  const until = Date.now() + timeoutMs
  for (;;) {
    if ((await handedOverHash(file, path)) === want) {
      return true
    }
    if (Date.now() >= until) {
      return false
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
}
