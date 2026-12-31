import { isPlainRecord } from '#shared/validation/plain-record'
import { homedir } from 'node:os'
import { execSecurityCommand, isKeychainNotFoundError } from '../../macos-keychain/generic-password'
import { writeLargeKeychainPassword } from '../../macos-keychain/write-large-password'
import {
  claudeConfigDirSpellings,
  claudeKeychainService,
  decodeKeychainPasswordText,
  getKeychainUser
} from './keychain'
import { approvalFailure, forgetKeychainApproval, writeAndVerify } from './keychain-approval-reads'

const KEYCHAIN_WRITE_TIMEOUT_MS = 15_000
// Leave headroom inside security(1)'s 4096-byte interactive line buffer.
const SECURITY_INTERACTIVE_MAX_BYTES = 4096 - 64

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

/** Returns the Keychain services it could not delete, so a caller can name them for cleanup. */
export async function deleteClaudeKeychainCredentials(
  configDir: string,
  userHome = homedir()
): Promise<string[]> {
  if (process.platform !== 'darwin') {
    return []
  }
  const services = new Set(
    (await claudeConfigDirSpellings(configDir, userHome)).map(claudeKeychainService)
  )
  const left: string[] = []
  for (const service of services) {
    await deleteKeychainService(service).catch((error: unknown) => {
      console.warn(`[claude-accounts] Could not remove Keychain item ${service}:`, error)
      left.push(service)
    })
  }
  return left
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
