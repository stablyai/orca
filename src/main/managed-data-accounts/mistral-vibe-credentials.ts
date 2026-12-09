import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { z } from 'zod'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'

function readCredential(home: string, name: string): string {
  const path = join(home, name)
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) {
    throw new Error('Vibe credentials must be regular files smaller than 1 MiB.')
  }
  return readFileSync(path, 'utf8')
}

export function captureMistralVibeCredentials(source: string, destination: string): string[] {
  const files: Record<string, string> = {}
  try {
    const mechanism = z
      .object({ mechanism: z.enum(['api_key', 'oidc']) })
      .parse(JSON.parse(readCredential(source, 'auth_mechanism.json'))).mechanism
    files['auth_mechanism.json'] = JSON.stringify({ version: 1, mechanism, source: 'explicit' })
    if (mechanism === 'api_key') {
      const key = parseEnv(readCredential(source, '.env')).MISTRAL_API_KEY
      if (!key?.trim() || /[\r\n]/.test(key)) {
        throw new Error('Missing API key')
      }
      files['.env'] = `MISTRAL_API_KEY=${JSON.stringify(key)}\n`
    } else {
      const content = readCredential(source, 'oidc_tokens.json')
      const store = z
        .object({
          version: z.literal(1),
          entries: z.object({ 'cli-oidc:v1:tokens': z.string() }).strict()
        })
        .parse(JSON.parse(content))
      z.object({
        version: z.literal(1),
        issuer: z.string().min(1),
        client_id: z.string().min(1),
        audience: z.string(),
        subject: z.string().min(1),
        access_token: z.string().min(1),
        refresh_token: z.string().nullable(),
        id_token: z.string().min(1),
        expires_at: z.number()
      }).parse(JSON.parse(store.entries['cli-oidc:v1:tokens']))
      files['oidc_tokens.json'] = JSON.stringify(store)
    }
  } catch {
    // Parser errors can include credentials.
    throw new Error('Vibe login did not save supported credentials. Run setup again.')
  }
  for (const [name, content] of Object.entries(files)) {
    if (existsSync(join(destination, name)) || !writeSecureFile(join(destination, name), content)) {
      throw new Error('Could not securely save Vibe credentials.')
    }
  }
  return ['mistral']
}
