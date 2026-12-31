import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { execSecurityCommand } from '../../macos-keychain/generic-password'
import {
  detachKeychainApprovalRead,
  needsKeychainApproval,
  readClaudeKeychainPassword
} from './keychain-approval-reads'

const ACTIVE_CLAUDE_SERVICE = 'Claude Code-credentials'
export async function readActiveClaudeKeychainCredentialsStrict(
  configDir?: string,
  renewalDir?: string
): Promise<string | null> {
  if (!configDir) {
    return readClaudeKeychainPassword(claudeKeychainService(), getKeychainUser())
  }
  // Profile aliases must never fall back to System default credentials.
  const services = (await claudeConfigDirKeychainAliases(configDir, renewalDir)).map(
    claudeKeychainService
  )
  const account = getKeychainUser()
  if (renewalDir && services.length === 2 && !services.some(needsKeychainApproval)) {
    return readKeychainAliasInOneProcess(services[0], services[1], account)
  }
  for (const service of services) {
    const credentials = await readClaudeKeychainPassword(service, account)
    if (credentials) {
      return credentials
    }
  }
  return null
}

async function readKeychainAliasInOneProcess(
  service: string,
  alias: string,
  account: string
): Promise<string | null> {
  // Services are constants with hashed suffixes and account is allowlisted for the command input.
  const lookup = (name: string) => `find-generic-password -s "${name}" -a "${account}" -w\n`
  const marker = 'orca-keychain-lookup-complete'
  try {
    const { stdout } = await execSecurityCommand(['-i'], ({ stdin, stderr }) => {
      if (!stdin || !stderr) {
        throw new Error('Could not open macOS Keychain command streams.')
      }
      let status = ''
      const onStatus = (chunk: Buffer) => {
        status += chunk.toString()
        if (status.includes(`unknown command "${marker}"\n`)) {
          stderr.off('data', onStatus)
          // The marker follows the first result on stderr. Only a miss may try the alias.
          const missing = status.includes('find-generic-password: returned -25300\n')
          stdin.end(missing ? lookup(alias) : '\n')
        }
      }
      stdin.on('error', () => stderr.off('data', onStatus))
      stderr.on('data', onStatus)
      stdin.write(`${lookup(service)}${marker}\n`)
    })
    if (stdout.trim()) {
      return stdout.trim()
    }
  } catch (error) {
    // The exit status belongs to the alias. Earlier diagnostics describe the first lookup.
    if (error instanceof Error && 'code' in error && error.code === 44) {
      return null
    }
  }
  throw new Error('Could not read the macOS Keychain item for the Claude login.')
}

const KEYCHAIN_ACCOUNT_PATTERN = /^[a-zA-Z0-9._-]+$/
const CLAUDE_CODE_FALLBACK_USER = 'claude-code-user'

export function getKeychainUser(): string {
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

async function claudeConfigDirKeychainAliases(
  configDir: string,
  resolvedDir = configDir
): Promise<string[]> {
  const aliases = [configDir]
  const missingSegments: string[] = []
  let existingPath = resolvedDir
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
    const credentials = await readClaudeKeychainPassword(service, account)
    if (credentials) {
      return decodeKeychainPasswordText(credentials)
    }
  }
  return null
}

/** Preserve each item's exact location so a rejected promotion restores even inactive aliases. */
export async function snapshotClaudeKeychainCredentials(configDir: string): Promise<{
  entries: Map<string, string>
  active: string | null
}> {
  const dirs = await claudeConfigDirKeychainAliases(configDir)
  const entries = new Map<string, string>()
  const account = getKeychainUser()
  const services = new Set<string>()
  for (const dir of [...dirs, ...expandConfigDirSpellings(dirs, homedir())]) {
    const service = claudeKeychainService(dir)
    if (services.has(service)) {
      continue
    }
    services.add(service)
    detachKeychainApprovalRead(service)
    const value = await readClaudeKeychainPassword(service, account)
    if (value) {
      entries.set(dir, decodeKeychainPasswordText(value))
    }
  }
  return { entries, active: entries.get(configDir) ?? entries.get(dirs[1]) ?? null }
}
