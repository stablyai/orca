import { readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'

const NON_GOOGLE_METHODS = new Set(['gemini-api-key', 'agent-platform'])

/** Removes ACP's persisted non-Google choice so agy returns to its own Google login. Best effort:
 *  a cache that cannot be read or removed is left alone and the launch keeps going. */
export async function clearAntigravityNonGoogleAcpAuthState(
  geminiHome: string,
  assertCurrent?: () => void
): Promise<void> {
  const path = join(geminiHome, 'antigravity-cli', 'cache', 'acp-auth-state.json')
  const contents = await readFile(path, 'utf8').catch(() => null)
  if (contents === null) {
    return
  }
  let state: unknown
  try {
    state = JSON.parse(contents)
  } catch {
    return
  }
  if (
    typeof state !== 'object' ||
    state === null ||
    !('methodId' in state) ||
    typeof state.methodId !== 'string' ||
    !NON_GOOGLE_METHODS.has(state.methodId)
  ) {
    return
  }
  assertCurrent?.()
  await unlink(path).catch(() => undefined)
}
