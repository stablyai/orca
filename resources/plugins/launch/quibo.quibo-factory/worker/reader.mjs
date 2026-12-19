import { createPgReader } from './quibo-core.mjs'

const KEYCHAIN_SERVICE = 'quibo-factory-dsn'

/** @param {string} envFile The `envFile` setting; empty means the macOS Keychain. */
export function openReader(envFile) {
  // No guessed default: it could read another project's database.
  const dsn = envFile
    ? { envFile, key: 'DATABASE_URL' }
    : { keychain: { service: KEYCHAIN_SERVICE } }
  return createPgReader({ dsn })
}
