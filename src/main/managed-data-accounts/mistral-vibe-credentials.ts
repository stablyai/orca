import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { z } from 'zod'
import { stageCredentialFile } from '../credentials/credential-file-io'
import {
  LOCAL_READ_OPEN_FLAGS,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'

const MAX_CREDENTIAL_BYTES = 1024 * 1024

async function readCredential(home: string, name: string): Promise<string> {
  const path = join(home, name)
  const expected = await lstat(path, { bigint: true })
  if (
    !expected.isFile() ||
    expected.size > MAX_CREDENTIAL_BYTES ||
    (!constants.O_NOFOLLOW && expected.ino === 0n)
  ) {
    throw new Error('Invalid Vibe credential file')
  }
  const handle = await open(path, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0))
  try {
    const actual = await handle.stat({ bigint: true })
    if (
      !actual.isFile() ||
      actual.dev !== expected.dev ||
      actual.ino !== expected.ino ||
      actual.size > MAX_CREDENTIAL_BYTES
    ) {
      throw new Error('Invalid Vibe credential file')
    }
    return (await readLocalFileBounded(handle, MAX_CREDENTIAL_BYTES, Number(actual.size))).toString(
      'utf8'
    )
  } finally {
    await handle.close()
  }
}

export async function captureMistralVibeCredentials(
  source: string,
  destination: string
): Promise<string[]> {
  const files: Record<string, string> = {}
  try {
    const mechanism = z
      .object({ mechanism: z.enum(['api_key', 'oidc']) })
      .parse(JSON.parse(await readCredential(source, 'auth_mechanism.json'))).mechanism
    files['auth_mechanism.json'] = JSON.stringify({ version: 1, mechanism, source: 'explicit' })
    if (mechanism === 'api_key') {
      const key = parseEnv(await readCredential(source, '.env')).MISTRAL_API_KEY
      if (!key?.trim() || /[\r\n]/.test(key)) {
        throw new Error('Missing API key')
      }
      files['.env'] = `MISTRAL_API_KEY=${JSON.stringify(key)}\n`
    } else {
      const content = await readCredential(source, 'oidc_tokens.json')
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
  try {
    for (const [name, content] of Object.entries(files)) {
      await stageCredentialFile(join(destination, name), content, {
        createDirectory: true,
        exclusive: true,
        requirePrivateWindowsFile: true
      })
    }
  } catch {
    throw new Error('Could not securely save Vibe credentials.')
  }
  return ['mistral']
}
