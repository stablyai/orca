import { realpath } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  openLocalRegularFile,
  readLocalFilePrefix
} from '../../../filesystem/local-file-io/local-regular-file-read'
import { resolveSessionFilePath } from '../../../native-chat/session-file-resolver'
import {
  CODEX_ROLLOUT_HEADER_BYTES,
  parseCodexRolloutSessionMetaId
} from './codex-rollout-session-meta'

// Selection and launch can see the same store through different account-home links.
const locations = new BoundedMap<string, string>({ maxEntries: 256 })

/**
 * Checks for a thread's rollout in one store. A verified hint proves the rollout is present.
 * Use fresh discovery in each store when comparing separate copies.
 */
export async function locateCodexAccountRollout(
  sessionsDir: string,
  threadId: string,
  options: { signal?: AbortSignal; includeCompressed?: boolean } = {}
): Promise<string | null> {
  const { signal, includeCompressed = false } = options
  signal?.throwIfAborted()
  const root = isWslUncPath(sessionsDir) ? null : await realpath(sessionsDir).catch(() => null)
  signal?.throwIfAborted()
  const id = threadId.trim()
  const key = root && !isWslUncPath(root) ? JSON.stringify([root, id, includeCompressed]) : null
  if (key && root) {
    const location = locations.get(key)
    if (location) {
      const candidate = join(sessionsDir, location)
      const verified = await verifiesRollout(candidate, join(root, location), id, signal)
      signal?.throwIfAborted()
      if (verified) {
        return candidate
      }
      if (locations.peek(key) === location) {
        locations.delete(key)
      }
    }
  }

  const found = await resolveSessionFilePath(
    'codex',
    threadId,
    {
      codexSessionsDirs: [sessionsDir],
      strictErrors: true,
      includeCompressedCodex: includeCompressed
    },
    signal
  )
  signal?.throwIfAborted()
  // A miss can become a hit when the previous child flushes. Compressed twins use normal discovery.
  if (key && found?.endsWith('.jsonl')) {
    locations.set(key, relative(sessionsDir, found))
  }
  return found
}

async function verifiesRollout(
  candidate: string,
  expectedPath: string,
  threadId: string,
  signal?: AbortSignal
): Promise<boolean> {
  try {
    const actualPath = await realpath(candidate)
    signal?.throwIfAborted()
    if (actualPath !== expectedPath) {
      return false
    }
    const { handle } = await openLocalRegularFile(actualPath)
    try {
      signal?.throwIfAborted()
      const head = await readLocalFilePrefix(handle, CODEX_ROLLOUT_HEADER_BYTES)
      return parseCodexRolloutSessionMetaId(head) === threadId
    } finally {
      await handle.close()
    }
  } catch {
    return false
  }
}
