import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { MAX_HASHED_CONFIG_BYTES } from '../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'

/** Providers with a credential Pi's /login saved in auth.json, sorted; [] when it is missing or unreadable. */
export async function piStoredCredentialProviders(accountDir: string): Promise<string[]> {
  try {
    const authPath = join(accountDir, 'auth.json')
    if ((await stat(authPath)).size > MAX_HASHED_CONFIG_BYTES) {
      return []
    }
    const auth: unknown = JSON.parse((await readFile(authPath, 'utf8')).replace(/^\uFEFF/, ''))
    return auth && typeof auth === 'object' ? Object.keys(auth).sort() : []
  } catch {
    return []
  }
}
