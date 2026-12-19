import { createPgReader } from './quibo-core.mjs'

const KEYCHAIN_SERVICE = 'quibo-factory-dsn'

export class MissingDsnError extends Error {}

/** @param {string} envFile The `envFile` setting; empty means the macOS Keychain. */
export async function openReader(envFile) {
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
      missing = new MissingDsnError(error.message)
    }
  }
  throw missing
}
