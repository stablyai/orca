import { existsSync } from 'node:fs'
import type { BaseAgent } from 'ssh2'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import { createIdentityFilteredAgent } from './ssh-agent-identity-filter'
import { loadSsh2 } from './ssh2-module-load'
import { resolveSshConfigHomePath } from '../config/ssh-config-path-expansion'
import {
  isOpenSshConfigBackedTarget,
  targetIdentityFiles
} from '../system-transport/system-ssh-args'
import { readSshIdentityFile, readSshIdentityFileSync } from './ssh-identity-file-read'
import { isAuthError } from '../connection/reconnect/ssh-reconnect-error-classification'

// ssh2 discovers no keys itself; probe regular/FIDO2 default paths for users without agents.
const DEFAULT_KEY_NAMES = ['id_ed25519', 'id_rsa', 'id_ecdsa', 'id_dsa', 'id_xmss']
const DEFAULT_SECURITY_KEY_NAMES = ['id_ed25519_sk', 'id_ecdsa_sk']

const DEFAULT_KEY_PATHS = DEFAULT_KEY_NAMES.map((name) => `~/.ssh/${name}`)
const DEFAULT_IDENTITY_PATHS = [...DEFAULT_KEY_NAMES, ...DEFAULT_SECURITY_KEY_NAMES].map(
  (name) => `~/.ssh/${name}`
)
const WINDOWS_OPENSSH_AGENT_PIPE = '\\\\.\\pipe\\openssh-ssh-agent'

// IdentityFile paths were already expanded; compare expanded defaults too.
const EXPANDED_DEFAULT_KEY_PATHS = DEFAULT_IDENTITY_PATHS.map(resolveSshConfigHomePath)
// ssh -G prints its defaults (which vary by OpenSSH version) only when no IdentityFile is set.
const ALWAYS_IMPLICIT_IDENTITY_PATHS = ['id_rsa', 'id_ecdsa', 'id_ed25519'].map((name) =>
  resolveSshConfigHomePath(`~/.ssh/${name}`)
)

export type PrivateKeyFile = { path: string; contents: Buffer }

export function listDefaultIdentityFilePaths(): string[] {
  return [...DEFAULT_IDENTITY_PATHS]
}

export type SkippedIdentityFiles = Map<string, string>

export function findDefaultKeyFile(skipped?: SkippedIdentityFiles): PrivateKeyFile | undefined {
  for (const keyPath of DEFAULT_KEY_PATHS) {
    const key = existsSync(resolveSshConfigHomePath(keyPath))
      ? readPrivateKey(keyPath, skipped)
      : undefined
    if (key) {
      return key
    }
  }
  return undefined
}

function expandIdentityAgentEnv(value: string): string | undefined {
  if (value === 'SSH_AUTH_SOCK') {
    return process.env.SSH_AUTH_SOCK || undefined
  }

  let missingEnv = false
  const expanded = value.replace(/\$(\w+)|\$\{([^}]+)\}/g, (_match, bare, braced) => {
    const envName = String(bare || braced)
    const envValue = process.env[envName]
    if (envValue === undefined) {
      missingEnv = true
      return ''
    }
    return envValue
  })

  return missingEnv ? undefined : expanded
}

function resolveDefaultAgentSocket(): string | undefined {
  return (
    process.env.SSH_AUTH_SOCK ||
    (process.platform === 'win32' ? WINDOWS_OPENSSH_AGENT_PIPE : undefined)
  )
}

export function resolveAgentSocket(
  target: Pick<SshTarget, 'identityAgent' | 'configHost' | 'source' | 'host'>,
  resolved: Pick<SshResolvedConfig, 'identityAgent'> | null
): string | undefined {
  // ssh -G resolves raw OpenSSH tokens such as %d in imported targets; prefer that result.
  const configuredIdentityAgent = isOpenSshConfigBackedTarget(target)
    ? (resolved?.identityAgent ?? target.identityAgent)
    : (target.identityAgent ?? resolved?.identityAgent)
  if (configuredIdentityAgent != null) {
    const trimmed = configuredIdentityAgent.trim()
    if (!trimmed || trimmed.toLowerCase() === 'none') {
      return undefined
    }
    return expandIdentityAgentEnv(resolveSshConfigHomePath(trimmed))
  }
  return resolveDefaultAgentSocket()
}

function resolveExplicitPrivateKeyPaths(
  target: SshTarget,
  resolved: SshResolvedConfig | null
): string[] {
  const resolvedIdentities = (resolved?.identityFile ?? []).filter(
    (identityFile) => !EXPANDED_DEFAULT_KEY_PATHS.includes(identityFile)
  )
  if (isOpenSshConfigBackedTarget(target) && resolved) {
    return resolvedIdentities
  }
  if (target.identityFile) {
    return targetIdentityFiles(target)
  }
  return resolvedIdentities
}

/** Whether expanded identity paths are the implicit default set `ssh -G` prints when none is configured. */
export function isImplicitDefaultIdentityList(paths: readonly string[]): boolean {
  return ALWAYS_IMPLICIT_IDENTITY_PATHS.every((path) => paths.includes(path))
}

export function resolveIdentityFilePaths(
  target: SshTarget,
  resolved: Pick<SshResolvedConfig, 'identityFile'> | null
): string[] {
  if (isOpenSshConfigBackedTarget(target) && resolved) {
    return resolved.identityFile
  }
  if (target.identityFile) {
    return targetIdentityFiles(target)
  }
  return resolved?.identityFile ?? []
}

const MAX_WARNED_IDENTITY_FILE_PROBLEMS = 64
const warnedIdentityFileProblems = new Set<string>()

// Reconnects/retries re-read keys; warn once per path/problem.
function warnSkippedIdentityFileOnce(keyPath: string, problem: string): void {
  const key = `${keyPath}\0${problem}`
  if (warnedIdentityFileProblems.has(key)) {
    return
  }
  if (warnedIdentityFileProblems.size >= MAX_WARNED_IDENTITY_FILE_PROBLEMS) {
    warnedIdentityFileProblems.clear()
  }
  warnedIdentityFileProblems.add(key)
  console.warn(`[ssh] Skipping identity file "${keyPath}": ${problem}`)
}

function readPrivateKey(
  keyPath: string,
  skipped: SkippedIdentityFiles | undefined
): PrivateKeyFile | undefined {
  const read = readSshIdentityFileSync(resolveSshConfigHomePath(keyPath))
  if (read.contents) {
    skipped?.delete(keyPath)
    return { path: keyPath, contents: read.contents }
  }
  if (read.problem) {
    skipped?.set(keyPath, read.problem)
    warnSkippedIdentityFileOnce(keyPath, read.problem)
  } else if (!EXPANDED_DEFAULT_KEY_PATHS.includes(resolveSshConfigHomePath(keyPath))) {
    // Absent defaults are normal; a configured key that is missing explains a later password prompt.
    skipped?.set(keyPath, 'it does not exist')
  }
  return undefined
}

function readPrivateKeys(keyPaths: string[], skipped?: SkippedIdentityFiles): PrivateKeyFile[] {
  const keys: PrivateKeyFile[] = []
  for (const keyPath of keyPaths) {
    const key = readPrivateKey(keyPath, skipped)
    if (key) {
      keys.push(key)
    }
  }
  return keys
}

function resolveExplicitPrivateKeys(
  target: SshTarget,
  resolved: SshResolvedConfig | null,
  skipped?: SkippedIdentityFiles
): PrivateKeyFile[] {
  return readPrivateKeys(resolveExplicitPrivateKeyPaths(target, resolved), skipped)
}

export function resolvePrivateKeys(
  target: SshTarget,
  resolved: SshResolvedConfig | null,
  skipped?: SkippedIdentityFiles
): PrivateKeyFile[] {
  const keyPaths = resolveIdentityFilePaths(target, resolved)
  if (keyPaths.length > 0 || resolved || target.identityFile || target.identityFileNone) {
    return readPrivateKeys(keyPaths, skipped)
  }
  const defaultKey = findDefaultKeyFile(skipped)
  return defaultKey ? [defaultKey] : []
}

/** Add skipped key paths/reasons to otherwise generic authentication errors. */
export function withSkippedIdentityFileDetail(
  error: unknown,
  skipped: SkippedIdentityFiles
): unknown {
  if (!(error instanceof Error) || !isAuthError(error) || skipped.size === 0) {
    return error
  }
  const detail = [...skipped].map(([keyPath, problem]) => `"${keyPath}" (${problem})`).join(', ')
  error.message = `${error.message.replace(/\.$/, '')}. Orca skipped identity file ${detail}.`
  return error
}

export function canUnlockPrivateKey(contents: Buffer, passphrase?: string): boolean {
  const { utils } = loadSsh2()
  const parsed = utils.parseKey(contents, passphrase)
  if (parsed instanceof Error) {
    return false
  }
  const keys = Array.isArray(parsed) ? parsed : [parsed]
  return keys.some((key) => key && typeof key.isPrivateKey === 'function' && key.isPrivateKey())
}

export function isUnencryptedPrivateKey(contents: Buffer): boolean {
  return canUnlockPrivateKey(contents)
}

export async function canUnlockPrivateKeyFile(
  keyPath: string,
  passphrase: string
): Promise<boolean> {
  const { contents } = await readSshIdentityFile(resolveSshConfigHomePath(keyPath))
  return Boolean(contents && canUnlockPrivateKey(contents, passphrase))
}

function isEncryptedPrivateKey(contents: Buffer): boolean {
  const { utils } = loadSsh2()
  const parsed = utils.parseKey(contents)
  return parsed instanceof Error && /passphrase|encrypted key|bad decrypt/i.test(parsed.message)
}

export function resolveUnencryptedExplicitPrivateKeys(
  target: SshTarget,
  resolved: SshResolvedConfig | null,
  skipped?: SkippedIdentityFiles
): PrivateKeyFile[] {
  return resolveExplicitPrivateKeys(target, resolved, skipped).filter((key) =>
    isUnencryptedPrivateKey(key.contents)
  )
}

/** Unencrypted identity files an agent dial leaves out because they are on a default path. */
export async function readHeldBackUnencryptedKeys(
  target: SshTarget,
  resolved: SshResolvedConfig | null
): Promise<PrivateKeyFile[]> {
  const explicitPaths = resolveExplicitPrivateKeyPaths(target, resolved)
  const seen = new Set<string>()
  const keys: PrivateKeyFile[] = []
  for (const path of resolveIdentityFilePaths(target, resolved)) {
    if (explicitPaths.includes(path)) {
      continue
    }
    const resolvedPath = resolveSshConfigHomePath(path)
    if (seen.has(resolvedPath)) {
      continue
    }
    seen.add(resolvedPath)
    const { contents } = await readSshIdentityFile(resolvedPath)
    if (contents && isUnencryptedPrivateKey(contents)) {
      keys.push({ path, contents })
    }
  }
  return keys
}

/** Passphrase-protected identity files left out of an agent dial, in configured order. */
export async function readHeldBackEncryptedKeys(
  target: SshTarget,
  resolved: SshResolvedConfig | null
): Promise<PrivateKeyFile[]> {
  const seen = new Set<string>()
  const keys: PrivateKeyFile[] = []
  for (const path of resolveIdentityFilePaths(target, resolved)) {
    const resolvedPath = resolveSshConfigHomePath(path)
    if (seen.has(resolvedPath)) {
      continue
    }
    seen.add(resolvedPath)
    const { contents } = await readSshIdentityFile(resolvedPath)
    if (contents && isEncryptedPrivateKey(contents)) {
      keys.push({ path, contents })
    }
  }
  return keys
}

export function findEncryptedPrivateKeyPath(keys: PrivateKeyFile[]): string | undefined {
  return keys.find((key) => isEncryptedPrivateKey(key.contents))?.path
}

// ssh -G reports an explicit `no` when unset, so a manual target's own setting must still apply.
export function isIdentitiesOnlyInEffect(
  target: SshTarget,
  resolved: Pick<SshResolvedConfig, 'identitiesOnly'> | null
): boolean {
  return isOpenSshConfigBackedTarget(target)
    ? (resolved?.identitiesOnly ?? target.identitiesOnly ?? false)
    : target.identitiesOnly === true || resolved?.identitiesOnly === true
}

export function resolveAgentConfigValue(
  agentSocket: string,
  target: SshTarget,
  resolved: SshResolvedConfig | null
): BaseAgent | string | undefined {
  if (!isIdentitiesOnlyInEffect(target, resolved)) {
    return agentSocket
  }

  return createIdentityFilteredAgent(agentSocket, resolveIdentityFilePaths(target, resolved))
}
