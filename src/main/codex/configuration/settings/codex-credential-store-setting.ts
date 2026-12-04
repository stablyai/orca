import { findTopLevelTomlStringSetting } from '../toml/config-toml-top-level-string'

const CREDENTIAL_STORE_KEY = 'cli_auth_credentials_store'
export const CODEX_FILE_CREDENTIAL_STORE_MARKER =
  '# orca: managed homes keep Codex sign-ins in auth.json'
const PINNED_FILE_STORE_LINE = `${CREDENTIAL_STORE_KEY} = "file" ${CODEX_FILE_CREDENTIAL_STORE_MARKER}`

/** Codex defaults to "file" when the root key is absent. */
export function readCodexCredentialStoreMode(config: string): string {
  return findTopLevelTomlStringSetting(config, CREDENTIAL_STORE_KEY)?.value ?? 'file'
}

/** True when Codex may keep its sign-in in the OS credential store instead of auth.json. */
export function codexCredentialStoreMayBypassAuthJson(config: string): boolean {
  const mode = readCodexCredentialStoreMode(config)
  return mode === 'keyring' || mode === 'auto'
}

function findSettingLine(config: string): { start: number; end: number; line: string } | null {
  const setting = findTopLevelTomlStringSetting(config, CREDENTIAL_STORE_KEY)
  if (!setting) {
    return null
  }
  const newline = config.indexOf('\n', setting.valueEnd)
  const end = newline === -1 ? config.length : newline
  return { start: setting.lineStart, end, line: config.slice(setting.lineStart, end) }
}

/**
 * Orca switches managed accounts by moving auth.json, and Codex keys keyring items by CODEX_HOME,
 * so a managed home must store its sign-in in the file even when the user's config says otherwise.
 */
export function pinCodexFileCredentialStore(config: string): string {
  if (readCodexCredentialStoreMode(config) === 'file') {
    return config
  }
  const setting = findSettingLine(config)
  if (!setting) {
    return config
  }
  const carriageReturn = setting.line.endsWith('\r') ? '\r' : ''
  return `${config.slice(0, setting.start)}${PINNED_FILE_STORE_LINE}${carriageReturn}${config.slice(setting.end)}`
}

/** Removes Orca's pin so it never reaches the user's own ~/.codex. */
export function stripCodexFileCredentialStorePin(config: string): string {
  if (!config.includes(CODEX_FILE_CREDENTIAL_STORE_MARKER)) {
    return config
  }
  const setting = findSettingLine(config)
  if (!setting || !setting.line.trimEnd().endsWith(CODEX_FILE_CREDENTIAL_STORE_MARKER)) {
    return config
  }
  return `${config.slice(0, setting.start)}${config.slice(Math.min(setting.end + 1, config.length))}`
}
