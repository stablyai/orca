import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

// models-store.json can pass 1 MiB with an OpenRouter catalog; parsing 2 MiB takes a few ms.
const MAX_STORED_JSON_BYTES = 2 * 1024 * 1024

/** Parsed JSON file from Pi's agent folder; undefined when it is missing, too large or unreadable. */
export async function readPiStoredJson(path: string): Promise<unknown> {
  try {
    return (await stat(path)).size > MAX_STORED_JSON_BYTES
      ? undefined
      : JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''))
  } catch {
    return undefined
  }
}

/** Providers with a credential Pi's /login saved in auth.json, sorted; [] when it is missing or unreadable. */
export async function piStoredCredentialProviders(accountDir: string): Promise<string[]> {
  const auth = await readPiStoredJson(join(accountDir, 'auth.json'))
  return auth && typeof auth === 'object' ? Object.keys(auth).sort() : []
}
