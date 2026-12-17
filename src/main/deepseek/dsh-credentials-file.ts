import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Document, isMap, isScalar, parseDocument } from 'yaml'
import { inCredentialFileOrder, stageCredentialFile } from '../credentials/credential-file-io'

const DSH_CREDENTIALS_FILENAME = '.credentials.yaml'
const DSH_CREDENTIALS_VERSION = 1
const DEEPSEEK_REF_NAME = 'DEEPSEEK_API_KEY'

export function resolveDshCredentialsPath(
  dshHome?: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const configured = dshHome?.trim() || env.DSH_HOME?.trim()
  const root = configured || join(homedir(), '.dsh')
  return join(root, DSH_CREDENTIALS_FILENAME)
}

function normalizeSingleLineKey(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  return trimmed && !/[\r\n]/.test(trimmed) ? trimmed : null
}

function isEnoent(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

export async function readDshDeepSeekApiKey(dshHome?: string): Promise<string | null> {
  const credentialsPath = resolveDshCredentialsPath(dshHome)
  let raw: string
  try {
    raw = await readFile(credentialsPath, 'utf8')
  } catch (error) {
    if (isEnoent(error)) {
      return null
    }
    return null
  }
  const document = parseDocument(raw, { uniqueKeys: true })
  if (document.errors.length > 0) {
    return null
  }
  const root: unknown = document.toJS()
  if (typeof root !== 'object' || root === null || Array.isArray(root)) {
    return null
  }
  const fields = root as Record<string, unknown>
  if ('version' in fields) {
    if (fields.version !== DSH_CREDENTIALS_VERSION) {
      return null
    }
    const refs = fields.refs
    if (typeof refs !== 'object' || refs === null || Array.isArray(refs)) {
      return null
    }
    return normalizeSingleLineKey((refs as Record<string, unknown>)[DEEPSEEK_REF_NAME])
  }
  return normalizeSingleLineKey(fields[DEEPSEEK_REF_NAME])
}

function isFlatPreReleaseMap(document: Document): boolean {
  if (!isMap(document.contents) || document.contents.items.length === 0) {
    return false
  }
  for (const pair of document.contents.items) {
    if (!isScalar(pair.key) || typeof pair.key.value !== 'string') {
      return false
    }
    if (pair.key.value === 'version' || pair.key.value === 'refs' || pair.key.value === 'records') {
      return false
    }
    if (!isScalar(pair.value) || typeof pair.value.value !== 'string') {
      return false
    }
  }
  return true
}

function migrateFlatDocumentToV1(document: Document): Document {
  const migrated = new Document({ version: DSH_CREDENTIALS_VERSION, refs: {} })
  if (isMap(document.contents)) {
    for (const pair of document.contents.items) {
      if (isScalar(pair.key) && typeof pair.key.value === 'string' && isScalar(pair.value)) {
        migrated.setIn(['refs', pair.key.value], pair.value.value)
      }
    }
  }
  return migrated
}

/** Mirror Orca's DeepSeek key into DSH's `.credentials.yaml` while preserving records and other refs. */
export function syncDshDeepSeekApiKey(apiKey: string | null, dshHome?: string): Promise<void> {
  const credentialsPath = resolveDshCredentialsPath(dshHome)
  return inCredentialFileOrder(credentialsPath, async () => {
    let raw: string | null = null
    try {
      raw = await readFile(credentialsPath, 'utf8')
    } catch (error) {
      if (!isEnoent(error)) {
        throw error
      }
    }

    if (apiKey === null) {
      if (raw === null) {
        return
      }
      const existing = parseDocument(raw, { intAsBigInt: true, uniqueKeys: true })
      if (existing.errors.length > 0 || !isMap(existing.contents)) {
        return
      }
      const hasVersioned = existing.hasIn(['refs', DEEPSEEK_REF_NAME])
      const hasFlat = !existing.has('version') && existing.has(DEEPSEEK_REF_NAME)
      if (!hasVersioned && !hasFlat) {
        return
      }
      if (hasVersioned) {
        existing.deleteIn(['refs', DEEPSEEK_REF_NAME])
      } else {
        existing.delete(DEEPSEEK_REF_NAME)
      }
      await stageCredentialFile(credentialsPath, existing.toString(), {
        durable: true,
        createDirectory: true
      })
      return
    }

    const trimmed = normalizeSingleLineKey(apiKey)
    if (!trimmed) {
      throw new Error('DeepSeek API key must be a non-empty single line')
    }

    let document: Document
    if (raw === null || raw.trim().length === 0) {
      document = new Document({ version: DSH_CREDENTIALS_VERSION })
    } else {
      const parsed = parseDocument(raw, { intAsBigInt: true, uniqueKeys: true })
      if (parsed.errors.length > 0) {
        throw new Error(`DSH credentials file at ${credentialsPath} is not valid YAML`)
      }
      if (parsed.contents === null) {
        document = new Document({ version: DSH_CREDENTIALS_VERSION })
      } else if (!isMap(parsed.contents)) {
        throw new Error(`DSH credentials file at ${credentialsPath} must be a YAML mapping`)
      } else if (isFlatPreReleaseMap(parsed)) {
        document = migrateFlatDocumentToV1(parsed)
      } else {
        document = parsed
      }
    }

    document.setIn(['version'], DSH_CREDENTIALS_VERSION)
    document.setIn(['refs', DEEPSEEK_REF_NAME], trimmed)
    await stageCredentialFile(credentialsPath, document.toString(), {
      durable: true,
      createDirectory: true
    })
  })
}
