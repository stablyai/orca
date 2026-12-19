import { createPgReader } from './quibo-core.mjs'
import { createSampleReader } from './sample-data.mjs'

const KEYCHAIN_SERVICE = 'quibo-factory-dsn'

export class MissingDsnError extends Error {}

function missingDsnMessage(envFile, cause) {
  if (envFile) {
    return cause
  }
  const keychain =
    process.platform === 'darwin' ? `, or add the Keychain entry ${KEYCHAIN_SERVICE}` : ''
  return `No database configured. Set the Database env file setting${keychain}.`
}

/**
 * @param {string} envFile The `envFile` setting; empty means the macOS Keychain.
 * @param {boolean} [sample] Read invented rows without opening any database.
 */
export async function openReader(envFile, sample = false) {
  if (sample) {
    return createSampleReader()
  }
  // No guessed default: it could read another project's database.
  const refs = envFile
    ? ['DATABASE_URL', 'LH_FACTORY_DB'].map((key) => ({ envFile, key }))
    : [{ keychain: { service: KEYCHAIN_SERVICE } }]
  let missing
  for (const dsn of refs) {
    try {
      return await createPgReader({ dsn })
    } catch (error) {
      // A missing DSN names only its source, never a value.
      if (!String(error?.message).startsWith('No Postgres DSN')) {
        throw error
      }
      missing = new MissingDsnError(missingDsnMessage(envFile, error.message))
    }
  }
  throw missing
}
