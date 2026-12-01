import { runProcess } from '@orca/process-host'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { hasSecretStore, getSecretStore } from '../../shared/secure-storage/secret-store'
import { writeSecureFileAsync } from '../../shared/secure-storage/secure-file-async-write'
import type { CursorUsageInput } from '../../shared/cursor-accounts/cursor-consumption'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { fetchCursorRateLimits } from '../rate-limits/providers/cursor/cursor-fetcher'
import { getCursorCliConfigPath } from '../rate-limits/providers/cursor/cursor-auth-paths'
import { parseCursorSessionToken } from '../rate-limits/providers/cursor/cursor-session-token'
import { cursorAuthText, type CursorLoginSnapshot } from './cursor-credential'
import {
  createCursorMacosLogin,
  type SecurityCall,
  type SecurityResult
} from './cursor-macos-login'
import { createCursorAccountVault } from './cursor-account-vault'
import { createCursorAccountPool, type CursorAccountPool } from './cursor-account-pool'
import type { CursorAccountPoolState } from '../../shared/cursor-accounts/cursor-account-pool-state'
import { runCursorAgentLogin } from './cursor-login-process'
import { openCursorLoginUrl } from './cursor-login-browser'

let publisher: ((state: CursorAccountPoolState) => void) | null = null

export function setCursorAccountPoolPublisher(next: (state: CursorAccountPoolState) => void): void {
  publisher = next
}

const VAULT_FILE = 'cursor-account-vault.json'

/** The pool is macOS-only. Unit tests import the launch spec and must not touch the keychain. */
export function cursorAccountPoolEnabled(): boolean {
  return process.platform === 'darwin' && process.env.VITEST !== 'true'
}

function runSecurity(call: SecurityCall): Promise<SecurityResult> {
  return runProcess({
    program: '/usr/bin/security',
    args: call.args,
    input: call.stdin ?? '',
    timeoutMs: 15_000
  }).then(
    (result) => ({ code: result.code, stdout: result.stdout, stderr: result.stderr }),
    () => ({ code: 1, stdout: '', stderr: '' })
  )
}

function plainRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  return Object.fromEntries(Object.entries(value))
}

async function readAuthInfo(): Promise<Record<string, unknown> | null> {
  try {
    const parsed = plainRecord(JSON.parse(await readFile(getCursorCliConfigPath(), 'utf8')))
    return parsed ? plainRecord(parsed.authInfo) : null
  } catch {
    return null
  }
}

async function writeAuthInfo(info: Record<string, unknown> | null): Promise<void> {
  const path = getCursorCliConfigPath()
  let body: Record<string, unknown> = {}
  try {
    const parsed = plainRecord(JSON.parse(await readFile(path, 'utf8')))
    if (!parsed) {
      throw new Error('Could not update the Cursor login.')
    }
    body = parsed
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code !== 'ENOENT') {
      throw new Error('Could not update the Cursor login.')
    }
  }
  if (info) {
    body.authInfo = info
  } else {
    delete body.authInfo
  }
  await mkdir(dirname(path), { recursive: true })
  const contents = `${JSON.stringify(body, null, 2)}\n`
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(tmp, contents, { mode: 0o600 })
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}

async function seal(plain: string): Promise<string> {
  if (!hasSecretStore()) {
    throw new Error('Cursor accounts need encryption, which is not available.')
  }
  const store = getSecretStore()
  if (!store.isEncryptionAvailable()) {
    throw new Error('Cursor accounts need encryption, which is not available.')
  }
  const cipher = store.encryptStringAsync
    ? await store.encryptStringAsync(plain)
    : store.encryptString(plain)
  return cipher.toString('base64')
}

async function openSealed(sealed: string): Promise<string> {
  return getSecretStore().decryptString(Buffer.from(sealed, 'base64'))
}

async function fetchAccountUsage(session: CursorLoginSnapshot): Promise<CursorUsageInput> {
  const token = parseCursorSessionToken(session.accessToken)
  if (!token) {
    return { status: 'error', error: 'Cursor signed in, but the login has no account id.' }
  }
  const limits = await fetchCursorRateLimits({
    authReadResult: {
      status: 'ok',
      session: {
        token,
        source: 'keychain',
        email: cursorAuthText(session.authInfo, 'email'),
        displayName: cursorAuthText(session.authInfo, 'displayName'),
        membershipType: null,
        subscriptionStatus: null
      }
    }
  })
  return {
    status: limits.status,
    error: limits.error,
    buckets: limits.buckets,
    monthly: limits.monthly ?? null,
    sharedPool: limits.usageMetadata?.sharedPool === true
  }
}

function createHostPool(): CursorAccountPool {
  const vault = createCursorAccountVault({
    path: join(getProfileUserDataPath(), VAULT_FILE),
    seal,
    open: openSealed,
    readFile: async (path) => {
      try {
        return await readFile(path, 'utf8')
      } catch (error) {
        const code = error instanceof Error && 'code' in error ? error.code : undefined
        if (code === 'ENOENT') {
          return null
        }
        throw error
      }
    },
    writeFile: async (path, contents) => {
      await writeSecureFileAsync(path, contents)
    }
  })
  const keychain = createCursorMacosLogin({ run: runSecurity, readAuthInfo, writeAuthInfo })
  return createCursorAccountPool({
    supported: true,
    readVault: () => vault.read(),
    writeVault: (next) => vault.write(next),
    readLogin: () => keychain.read(),
    writeLogin: (snapshot, expected) => keychain.write(snapshot, expected),
    clearLogin: (expected) => keychain.clear(expected),
    fetchUsage: fetchAccountUsage,
    onState: (state) => publisher?.(state),
    login: () => runCursorAgentLogin({ openUrl: openCursorLoginUrl })
  })
}

let singleton: CursorAccountPool | null = null

function disabledPool(): CursorAccountPool {
  return createCursorAccountPool({
    supported: false,
    readVault: async () => {
      throw new Error('unused')
    },
    writeVault: async () => {
      throw new Error('unused')
    },
    readLogin: async () => {
      throw new Error('unused')
    },
    writeLogin: async () => {
      throw new Error('unused')
    },
    clearLogin: async () => {
      throw new Error('unused')
    },
    fetchUsage: async () => {
      throw new Error('unused')
    },
    login: async () => {
      throw new Error('unused')
    }
  })
}

export function getCursorAccountPool(): CursorAccountPool {
  if (!cursorAccountPoolEnabled()) {
    return disabledPool()
  }
  singleton ??= createHostPool()
  return singleton
}

/** Installs the consuming login before cursor-agent starts. Does not write the IDE database. */
export async function prepareCursorLaunchLogin(): Promise<
  { key: string; target: string } | undefined
> {
  if (!cursorAccountPoolEnabled() || !hasSecretStore()) {
    return undefined
  }
  return getCursorAccountPool().prepareLaunch()
}

export async function ensureCursorConsumerReady(): Promise<string> {
  const prepared = await prepareCursorLaunchLogin()
  return prepared?.key ?? ''
}
