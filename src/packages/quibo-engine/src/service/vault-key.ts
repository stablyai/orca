import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { EngineError } from '../contracts/errors'
import { parseVaultKey } from '../environments'
import { ENV_KEYS, writeOwnerOnlyFile, type ServiceEnv } from './env-file'

export const vaultKeyFileFor = (envFile: string): string =>
  path.join(path.dirname(envFile), 'vault.key')

function readOwnerOnly(file: string): string | null {
  const stats = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stats) {
    return null
  }
  if (!stats.isFile()) {
    throw new EngineError('invalid', `${file} must be a regular file`)
  }
  if (process.platform !== 'win32') {
    if ((stats.mode & 0o077) !== 0 || stats.uid !== process.getuid?.()) {
      throw new EngineError('forbidden', `${file} must be owned by you with mode 600`)
    }
  }
  return fs.readFileSync(file, 'utf8').trim()
}

/**
 * Options, then the env file, then a key file beside it, made on first run.
 * Why a file: vault secrets stay on this host, and losing the key loses them.
 */
export function resolveVaultKey(
  options: Record<string, unknown>,
  env: ServiceEnv,
  envFile: string
): string {
  const given = typeof options.vaultKey === 'string' ? options.vaultKey : env[ENV_KEYS.vaultKey]
  const file = vaultKeyFileFor(envFile)
  let key = given || readOwnerOnly(file)
  if (!key) {
    key = randomBytes(32).toString('hex')
    writeOwnerOnlyFile(file, `${key}\n`)
  }
  parseVaultKey(key)
  return key
}
