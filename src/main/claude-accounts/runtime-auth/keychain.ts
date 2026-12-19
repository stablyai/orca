import { runProcess } from '@orca/process-host'
import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { basename, dirname, join } from 'node:path'
import {
  execSecurityCommand,
  isKeychainNotFoundError,
  readKeychainPassword
} from '../../macos-keychain/generic-password'

const ACTIVE_CLAUDE_SERVICE = 'Claude Code-credentials'
const KEYCHAIN_WRITE_TIMEOUT_MS = 15_000
// Leave headroom inside security(1)'s 4096-byte interactive line buffer.
const SECURITY_INTERACTIVE_MAX_BYTES = 4096 - 64
export async function readActiveClaudeKeychainCredentialsStrict(
  configDir?: string,
  noninteractive = false
): Promise<string | null> {
  const services = configDir
    ? (await claudeConfigDirKeychainAliases(configDir)).map(claudeKeychainService)
    : [claudeKeychainService()]
  const account = getKeychainUser()
  if (noninteractive) {
    return readQuietly(services, account)
  }
  for (const service of services) {
    const credentials = await readKeychainPassword(service, account)
    if (credentials) {
      return credentials
    }
  }
  return null
}

// Disable interaction in an isolated process before any lookup, including alias retries.
const QUIET_LOOKUP = `
ObjC.import('Security')
function run(args) {
  if ($.SecKeychainSetUserInteractionAllowed(false) !== 0) throw Error('No UI policy unavailable')
  const query = $.NSMutableDictionary.alloc.init
  query.setObjectForKey($.kSecClassGenericPassword, $.kSecClass)
  query.setObjectForKey($(args[0]), $.kSecAttrAccount)
  query.setObjectForKey($(true), $.kSecReturnData)
  query.setObjectForKey($.kSecUseAuthenticationUIFail, $.kSecUseAuthenticationUI)
  for (let i = 1; i < args.length; i++) {
    query.setObjectForKey($(args[i]), $.kSecAttrService)
    const data = Ref()
    const status = $.SecItemCopyMatching(query, data)
    if (status === -25300) continue
    if (status !== 0) throw Error('Keychain unavailable')
    return $.NSString.alloc.initWithDataEncoding(data[0], $.NSUTF8StringEncoding).js
  }
  return 'missing'
}`

const quietReads = new Map<string, Promise<string | null>>()
const deniedUntil = new Map<string, number>()

export function invalidateQuietClaudeKeychainReads(): void {
  quietReads.clear()
  deniedUntil.clear()
}

async function readQuietly(services: string[], account: string): Promise<string | null> {
  const key = [account, ...services].join(':')
  const pending = quietReads.get(key)
  if (pending) {
    return pending
  }
  if ((deniedUntil.get(key) ?? 0) > Date.now()) {
    throw new Error('Keychain access unavailable')
  }
  const read = runProcess({
    program: '/usr/bin/osascript',
    args: ['-l', 'JavaScript', '-e', QUIET_LOOKUP, '--', account, ...services],
    timeoutMs: 3000,
    maxOutputBytes: 64 * 1024
  }).then(({ code, stdout, timedOut }) => {
    if (timedOut || code !== 0 || !stdout.trim()) {
      throw new Error('Keychain access unavailable')
    }
    return stdout.trim() === 'missing' ? null : stdout.trim()
  })
  quietReads.set(key, read)
  try {
    return await read
  } catch {
    if (quietReads.get(key) === read) {
      const oldest = deniedUntil.keys().next().value
      if (deniedUntil.size >= 16 && oldest !== undefined) {
        deniedUntil.delete(oldest)
      }
      deniedUntil.set(key, Date.now() + 10_000)
    }
    throw new Error('Keychain access unavailable')
  } finally {
    if (quietReads.get(key) === read) {
      quietReads.delete(key)
    }
  }
}

const KEYCHAIN_ACCOUNT_PATTERN = /^[a-zA-Z0-9._-]+$/
const CLAUDE_CODE_FALLBACK_USER = 'claude-code-user'

function getKeychainUser(): string {
  // Match Claude 2.1+ fallback naming for invalid usernames, including SSO email addresses.
  let user: string
  try {
    user = process.env.USER || process.env.USERNAME || userInfo().username
  } catch {
    return CLAUDE_CODE_FALLBACK_USER
  }
  return KEYCHAIN_ACCOUNT_PATTERN.test(user) ? user : CLAUDE_CODE_FALLBACK_USER
}

export function claudeKeychainService(configDir?: string): string {
  if (!configDir) {
    return ACTIVE_CLAUDE_SERVICE
  }
  // Match Claude 2.1+ config-scoped Keychain naming.
  const suffix = createHash('sha256').update(configDir.normalize('NFC')).digest('hex').slice(0, 8)
  return `${ACTIVE_CLAUDE_SERVICE}-${suffix}`
}

async function claudeConfigDirKeychainAliases(configDir: string): Promise<string[]> {
  const aliases = [configDir]
  const missingSegments: string[] = []
  let existingPath = configDir
  while (true) {
    try {
      const canonical = join(await realpath(existingPath), ...missingSegments)
      if (canonical !== configDir) {
        aliases.push(canonical)
      }
      break
    } catch (error) {
      // Missing paths with parent traversal cannot prove an alias across symlinks.
      if (
        !(error instanceof Error) ||
        !('code' in error) ||
        error.code !== 'ENOENT' ||
        configDir.split(/[\\/]/).includes('..')
      ) {
        break
      }
      try {
        // A broken symlink has no known canonical target; do not guess its alias.
        await lstat(existingPath)
        break
      } catch (missingError) {
        if (
          !(missingError instanceof Error) ||
          !('code' in missingError) ||
          missingError.code !== 'ENOENT'
        ) {
          break
        }
      }
      const parent = dirname(existingPath)
      if (parent === existingPath) {
        break
      }
      // Preserve canonical Keychain lookup without recreating a removed config directory.
      missingSegments.unshift(basename(existingPath))
      existingPath = parent
    }
  }
  return aliases
}

/** Include literal home-variable spellings Claude may have hashed into Keychain names. */
export async function claudeConfigDirSpellings(
  configDir: string,
  userHome: string
): Promise<string[]> {
  const spellings = new Set<string>()
  for (const dir of await claudeConfigDirKeychainAliases(configDir)) {
    const trimmed = dir.replace(/[\\/]+$/, '')
    const rest = trimmed.startsWith(`${userHome}/`) ? trimmed.slice(userHome.length) : null
    for (const spelling of [trimmed, ...(rest ? [`~${rest}`, `$HOME${rest}`] : [])]) {
      spellings.add(spelling)
      spellings.add(`${spelling}/`)
    }
  }
  return [...spellings]
}

async function deleteKeychainService(service: string): Promise<void> {
  // Each delete removes only one Keychain item for this service.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await execSecurityCommand(['delete-generic-password', '-s', service])
    } catch (error) {
      if (isKeychainNotFoundError(error)) {
        break
      }
      throw new Error('Could not remove the macOS Keychain item for the Claude login.')
    }
  }
}

export async function deleteClaudeKeychainCredentials(
  configDir: string,
  userHome = homedir(),
  keepPrimary = false
): Promise<void> {
  if (process.platform !== 'darwin') {
    return
  }
  const services = new Set(
    (await claudeConfigDirSpellings(configDir, userHome)).map(claudeKeychainService)
  )
  if (keepPrimary) {
    services.delete(claudeKeychainService(configDir))
  }
  for (const service of services) {
    await deleteKeychainService(service)
  }
}

/** Decode macOS `security -w` hex output when the stored value contains non-ASCII UTF-8 bytes. */
export function decodeKeychainPasswordText(raw: string): string {
  if (/^(?:[0-9a-f]{2})+$/i.test(raw) && !raw.trimStart().startsWith('{')) {
    const decoded = Buffer.from(raw, 'hex').toString('utf8')
    if (decoded.trimStart().startsWith('{')) {
      return decoded
    }
  }
  return raw
}

/** Read Keychain credentials across every spelling Claude CLI may have hashed for `configDir`. */
export async function readClaudeKeychainCredentialsAllSpellings(
  configDir: string,
  userHome = homedir()
): Promise<string | null> {
  if (process.platform !== 'darwin') {
    return null
  }
  const account = getKeychainUser()
  const services = new Set(
    (await claudeConfigDirSpellings(configDir, userHome)).map(claudeKeychainService)
  )
  for (const service of services) {
    const credentials = await readKeychainPassword(service, account)
    if (credentials) {
      return decodeKeychainPasswordText(credentials)
    }
  }
  return null
}

function compactKeychainCredentials(credentials: string): string {
  try {
    return JSON.stringify(JSON.parse(credentials))
  } catch {
    return credentials
  }
}

/** Write OAuth credentials to the config-scoped macOS Keychain item. */
export async function writeActiveClaudeKeychainCredentials(
  configDir: string,
  credentials: string,
  beforeWrite?: () => void
): Promise<void> {
  if (process.platform !== 'darwin') {
    return
  }
  const service = claudeKeychainService(configDir)
  const account = getKeychainUser()
  if ([service, account].some((value) => /[\r\n"\\]/.test(value))) {
    throw new Error('The Claude macOS Keychain target is invalid.')
  }
  const payload = compactKeychainCredentials(credentials)
  const hex = Buffer.from(payload, 'utf8').toString('hex')
  const command = `add-generic-password -U -a "${account}" -s "${service}" -X ${hex}\n`
  // Keep secrets off process argv; refuse payloads that exceed security -i's 4096-byte line buffer.
  if (Buffer.byteLength(command) > SECURITY_INTERACTIVE_MAX_BYTES) {
    throw new Error('Claude credentials exceed the macOS Keychain interactive command limit.')
  }
  beforeWrite?.()
  try {
    await execSecurityCommand(
      ['-i'],
      ({ stdin }) => {
        if (!stdin) {
          throw new Error('Could not open macOS Keychain command streams.')
        }
        stdin.on('error', () => {})
        stdin.end(command)
      },
      KEYCHAIN_WRITE_TIMEOUT_MS
    )
  } catch {
    throw new Error('Could not update the macOS Keychain item for the Claude login.')
  }
  const verified = await readKeychainPassword(service, account)
  if (!verified || decodeKeychainPasswordText(verified) !== payload) {
    throw new Error('Could not verify the updated macOS Keychain item for the Claude login.')
  }
}
