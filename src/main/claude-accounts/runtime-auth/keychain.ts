import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { isPlainRecord } from '#shared/validation/plain-record'
import { execSecurityCommand, isKeychainNotFoundError } from '../../macos-keychain/generic-password'
import { writeLargeKeychainPassword } from '../../macos-keychain/write-large-password'
import {
  APPROVAL_TIMEOUT_MS,
  approvalFailure,
  canBatch,
  forgetKeychainApproval,
  readForSignIn,
  readInBackground,
  trackRead,
  writeAndVerify
} from './keychain-approval-reads'

const ACTIVE_CLAUDE_SERVICE = 'Claude Code-credentials'
const KEYCHAIN_WRITE_TIMEOUT_MS = 15_000
// Leave headroom inside security(1)'s 4096-byte interactive line buffer.
const SECURITY_INTERACTIVE_MAX_BYTES = 4096 - 64
export async function readActiveClaudeKeychainCredentialsStrict(
  configDir: string | undefined,
  signal: AbortSignal,
  batchAliases = false
): Promise<string | null> {
  if (!configDir) {
    return readInBackground(claudeKeychainService(), getKeychainUser(), signal)
  }
  // Profile aliases must never fall back to System default credentials.
  const services = [
    ...new Set((await claudeConfigDirKeychainAliases(configDir)).map(claudeKeychainService))
  ]
  const account = getKeychainUser()
  signal.throwIfAborted()
  if (
    batchAliases &&
    services.length === 2 &&
    services.every((service) => canBatch(service, account))
  ) {
    return readKeychainAliasInOneProcess(services[0], services[1], account, signal)
  }
  for (const service of services) {
    const credentials = await readInBackground(service, account, signal)
    if (credentials) {
      return credentials
    }
  }
  return null
}

async function readKeychainAliasInOneProcess(
  service: string,
  alias: string,
  account: string,
  signal: AbortSignal
): Promise<string | null> {
  // Services are constants with hashed suffixes and account is allowlisted for the command input.
  const lookup = (name: string) => `find-generic-password -s "${name}" -a "${account}" -w\n`
  const marker = 'orca-keychain-lookup-complete'
  const primary = Promise.withResolvers<string | null>()
  let primaryError: Error | undefined
  let missing = false
  let triedAlias = false
  const result = execSecurityCommand(
    'interactive-read',
    ({ stdin, stderr }) => {
      if (!stdin || !stderr) {
        throw new Error('Could not open macOS Keychain command streams.')
      }
      let status = ''
      const onStatus = (chunk: Buffer) => {
        status += chunk.toString()
        if (status.includes(`unknown command "${marker}"\n`)) {
          stderr.off('data', onStatus)
          // The marker follows the first result on stderr. Only a miss may try the alias.
          const code = /find-generic-password: returned (-?\d+)\n/.exec(status)?.[1]
          if (code === '-25300') {
            missing = true
            primary.resolve(null)
            triedAlias = !signal.aborted && canBatch(alias, account)
            if (triedAlias) {
              trackRead(alias, account, result)
            }
          } else if (code) {
            primaryError = Object.assign(new Error('Keychain lookup failed.'), {
              code: Number(code) & 255
            })
          }
          stdin.end(triedAlias ? lookup(alias) : '\n')
        }
      }
      stdin.on('error', () => stderr.off('data', onStatus))
      stderr.on('data', onStatus)
      stdin.write(`${lookup(service)}${marker}\n`)
    },
    APPROVAL_TIMEOUT_MS
  ).then(
    ({ stdout }) => {
      if (stdout.trim() && !primaryError) {
        return stdout.trim()
      }
      if (missing && !triedAlias) {
        return readInBackground(alias, account, signal)
      }
      throw (
        primaryError ?? new Error('Could not read the macOS Keychain item for the Claude login.')
      )
    },
    (error: unknown) => {
      if (triedAlias && error instanceof Error && 'code' in error && error.code === 44) {
        return null
      }
      throw primaryError ?? error
    }
  )
  void result.then(primary.resolve, primary.reject)
  trackRead(service, account, primary.promise)
  return result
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
  return expandConfigDirSpellings(await claudeConfigDirKeychainAliases(configDir), userHome)
}

function expandConfigDirSpellings(dirs: string[], userHome: string): string[] {
  const spellings = new Set<string>()
  for (const dir of dirs) {
    const trimmed = dir.replace(/[\\/]+$/, '')
    const rest = trimmed.startsWith(`${userHome}/`) ? trimmed.slice(userHome.length) : null
    for (const spelling of [trimmed, ...(rest ? [`~${rest}`, `$HOME${rest}`] : [])]) {
      spellings.add(spelling)
      spellings.add(`${spelling}/`)
    }
  }
  return [...spellings]
}

async function deleteKeychainService(service: string, account?: string): Promise<void> {
  const target = ['delete-generic-password', '-s', service]
  if (account) {
    target.push('-a', account)
  }
  // Each delete removes only one Keychain item for this service.
  for (let attempt = 0; attempt < (account ? 1 : 4); attempt += 1) {
    try {
      await execSecurityCommand(target)
    } catch (error) {
      if (isKeychainNotFoundError(error)) {
        break
      }
      throw new Error('Could not remove the macOS Keychain item for the Claude login.')
    }
  }
  forgetKeychainApproval(service, account ?? getKeychainUser())
}

// Re-auth owns only the current account at this exact spelling.
export async function deleteActiveClaudeKeychainCredentials(configDir: string): Promise<void> {
  if (process.platform !== 'darwin') {
    return
  }
  await deleteKeychainService(claudeKeychainService(configDir), getKeychainUser())
}

export async function deleteClaudeKeychainCredentials(
  configDir: string,
  userHome = homedir()
): Promise<void> {
  if (process.platform !== 'darwin') {
    return
  }
  const services = new Set(
    (await claudeConfigDirSpellings(configDir, userHome)).map(claudeKeychainService)
  )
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
    const { value: credentials } = await readForSignIn(service, account)
    if (credentials) {
      return decodeKeychainPasswordText(credentials)
    }
  }
  return null
}

async function unchangedSince(service: string, account: string, started: number): Promise<boolean> {
  const attrs = await execSecurityCommand([
    'find-generic-password',
    '-s',
    service,
    '-a',
    account
  ]).catch(() => null)
  const modified = /"mdat"<timedate>=[^\n]*?"(\d{14})Z/.exec(attrs?.stdout ?? '')?.[1]
  // Keychain dates have second precision, so the entire starting second is ambiguous.
  return !!modified && modified < new Date(started).toISOString().replace(/\D/g, '').slice(0, 14)
}

/** Preserve each item's exact location so a rejected promotion restores even inactive aliases. */
export async function snapshotClaudeKeychainCredentials(configDir: string): Promise<{
  entries: Map<string, string>
  active: string | null
}> {
  const dirs = await claudeConfigDirKeychainAliases(configDir)
  const entries = new Map<string, string>()
  const account = getKeychainUser()
  const found = new Map<string, { dir: string; value: string; started: number }>()
  const services = new Set<string>()
  for (const dir of [...dirs, ...expandConfigDirSpellings(dirs, homedir())]) {
    const service = claudeKeychainService(dir)
    if (services.has(service)) {
      continue
    }
    services.add(service)
    const { value, started } = await readForSignIn(service, account)
    if (value) {
      found.set(service, { dir, value, started })
    }
  }
  // Checked after every read, since Claude can renew one item while another one's prompt is open.
  for (const [service, { dir, value, started }] of found) {
    const latest = (await unchangedSince(service, account, started))
      ? value
      : (await readForSignIn(service, account)).value
    if (latest) {
      entries.set(dir, decodeKeychainPasswordText(latest))
    }
  }
  return { entries, active: entries.get(configDir) ?? entries.get(dirs[1]) ?? null }
}

function compactKeychainCredentials(credentials: string): string {
  try {
    return JSON.stringify(JSON.parse(credentials))
  } catch {
    return credentials
  }
}

// Claude can renew an MCP login during verification. An older or other login has another token.
function claudeAccessToken(raw: string | null): unknown {
  try {
    const parsed: unknown = raw && JSON.parse(raw)
    return isPlainRecord(parsed) && isPlainRecord(parsed.claudeAiOauth)
      ? parsed.claudeAiOauth.accessToken
      : undefined
  } catch {
    return undefined
  }
}

const VERIFY_FAILED = 'Could not verify the updated macOS Keychain item for the Claude login.'
const WRITE_FAILED = 'Could not update the macOS Keychain item for the Claude login.'

/** Write OAuth credentials to the config-scoped macOS Keychain item. */
export async function writeActiveClaudeKeychainCredentials(
  configDir: string,
  credentials: string,
  onWritten?: () => void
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
  const prefix = `add-generic-password -U -a "${account}" -s "${service}" -X `
  const commandBytes = Buffer.byteLength(prefix) + 2 * Buffer.byteLength(payload) + 1
  const large = commandBytes > SECURITY_INTERACTIVE_MAX_BYTES
  const verified = await writeAndVerify(service, account, async () => {
    try {
      if (large) {
        await writeLargeKeychainPassword(service, account, payload, KEYCHAIN_WRITE_TIMEOUT_MS)
      } else {
        const command = `${prefix}${Buffer.from(payload, 'utf8').toString('hex')}\n`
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
      }
    } catch {
      throw new Error(WRITE_FAILED)
    }
    onWritten?.()
  }).catch((error: unknown) => {
    if (approvalFailure(error)) {
      return payload
    }
    throw error
  })
  const saved = verified && decodeKeychainPasswordText(verified)
  const token = claudeAccessToken(saved)
  if (saved !== payload && (!token || token !== claudeAccessToken(payload))) {
    throw new Error(VERIFY_FAILED)
  }
}
