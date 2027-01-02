import { redactProviderTokens } from '#shared/observability/redactor'
import { readFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE } from '#shared/agent-accounts/claude/claude-sign-in-link'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { HostCopyError } from '#shared/host-copy/host-copy-error'
import { buildConfiguredProxyEnv, type NetworkProxySettings } from '#shared/network/network-proxy'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'
import { resolveClaudeGlobalConfigFileAsync } from '../../claude/configuration/claude-folder-trust-file-async'
import { readClaudeWindowsEntry } from '../runtime-auth/claude-windows-credentials'
import { claudeStateLogin, type ClaudeFolderLogin } from './claude-account-folder'

export type ClaudeCommandConfig = {
  windowsPath: string
  linuxPath: string | null
  wslDistro: string | null
}

export type ClaudeCommandOptions = {
  signal?: AbortSignal
  keepStdinOpen?: boolean
  /** BROWSER for Claude, as Claude's own host sees the path. */
  browser?: string
  onStdout?: (text: string) => void
  /** Requires `keepStdinOpen`. */
  onStdin?: (send: (text: string) => void) => void
  configuredCommand?: string
  resolveBaseEnvironment?: () => Promise<Record<string, string>>
  networkProxySettings?: NetworkProxySettings
}

type FileSnapshot =
  | { kind: 'present'; contents: string }
  | { kind: 'absent'; error: unknown }
  | { kind: 'unreadable'; error: unknown }

export type ClaudeLoginBaseline = {
  stateFile: string
  state: FileSnapshot
  login: ClaudeFolderLogin | null
  credentials: FileSnapshot
}

type ClaudeInteractiveCredentialCheck =
  | { kind: 'valid' }
  | { kind: 'unreadable' }
  | {
      kind: 'missing'
      reason: 'absent' | 'no-oauth-account' | 'unchanged-credentials'
      error?: unknown
    }

function hostPathStyle(): 'win32' | 'posix' {
  return sep === '\\' ? 'win32' : 'posix'
}

async function readFileSnapshotAsync(filePath: string): Promise<FileSnapshot> {
  try {
    return { kind: 'present', contents: await readFile(filePath, 'utf8') }
  } catch (error) {
    return isDefinitiveAbsence(error) ? { kind: 'absent', error } : { kind: 'unreadable', error }
  }
}

/** The login where Claude keeps it: Windows Credential Manager or `.credentials.json`. */
async function readCredentialsSnapshot(configDir: string): Promise<FileSnapshot> {
  if (process.platform === 'win32') {
    const entry = await readClaudeWindowsEntry({
      credentialsFileConfigDir: configDir,
      keychainConfigDir: configDir
    })
    if (entry.kind === 'found') {
      return { kind: 'present', contents: entry.contents }
    }
    if (entry.kind === 'unreadable' || entry.kind === 'unavailable') {
      return { kind: 'unreadable', error: new Error('The saved Claude login could not be read.') }
    }
  }
  return readFileSnapshotAsync(join(configDir, '.credentials.json'))
}

function parseLoginFromStateContents(contents: string): ClaudeFolderLogin | null {
  try {
    const parsed: unknown = parseJsonWithoutByteOrderMark(contents)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return claudeStateLogin(Object.fromEntries(Object.entries(parsed)))
    }
  } catch {
    // Malformed or partial JSON has no valid oauthAccount.
  }
  return null
}

function loginChanged(before: ClaudeFolderLogin | null, after: ClaudeFolderLogin): boolean {
  return (
    before === null ||
    before.email !== after.email ||
    before.organizationUuid !== after.organizationUuid ||
    before.organizationName !== after.organizationName
  )
}

export async function captureClaudeLoginBaseline(
  configDirPath: string
): Promise<ClaudeLoginBaseline> {
  const stateFile = await resolveClaudeGlobalConfigFileAsync({
    env: { CLAUDE_CONFIG_DIR: configDirPath },
    homeDir: configDirPath,
    style: hostPathStyle()
  })
  const [state, credentials] = await Promise.all([
    readFileSnapshotAsync(stateFile),
    readCredentialsSnapshot(configDirPath)
  ])
  return {
    stateFile,
    state,
    login: state.kind === 'present' ? parseLoginFromStateContents(state.contents) : null,
    credentials
  }
}

/** Verify that a Windows interactive Claude login actually wrote new credentials before succeeding. */
export async function checkClaudeInteractiveLoginCredentials(
  configDirPath: string,
  baseline: ClaudeLoginBaseline | null
): Promise<ClaudeInteractiveCredentialCheck> {
  const stateFile = await resolveClaudeGlobalConfigFileAsync({
    env: { CLAUDE_CONFIG_DIR: configDirPath },
    homeDir: configDirPath,
    style: hostPathStyle()
  })
  // Read state once directly so transient Windows locks never poison readClaudeFolderLoginAsync's cooldown cache.
  const currentState = await readFileSnapshotAsync(stateFile)
  if (currentState.kind === 'unreadable') {
    return { kind: 'unreadable' }
  }
  if (currentState.kind === 'absent') {
    return { kind: 'missing', reason: 'absent', error: currentState.error }
  }
  const currentLogin = parseLoginFromStateContents(currentState.contents)
  if (!currentLogin) {
    return { kind: 'missing', reason: 'no-oauth-account' }
  }
  if (
    !baseline ||
    baseline.state.kind !== 'present' ||
    loginChanged(baseline.login, currentLogin)
  ) {
    return { kind: 'valid' }
  }
  const currentCredentials = await readCredentialsSnapshot(configDirPath)
  const credentialsChanged =
    stateFile !== baseline.stateFile ||
    currentCredentials.kind === 'unreadable' ||
    (currentCredentials.kind === 'present' &&
      (baseline.credentials.kind !== 'present' ||
        currentCredentials.contents !== baseline.credentials.contents))
  return credentialsChanged
    ? { kind: 'valid' }
    : { kind: 'missing', reason: 'unchanged-credentials' }
}

/** Returns null when an interactive login exit with unknown exit code has verified credentials. */
export async function resolveClaudeUnknownExitError(
  configDirPath: string,
  baseline: ClaudeLoginBaseline | null
): Promise<Error | null> {
  const credentialCheck = await checkClaudeInteractiveLoginCredentials(configDirPath, baseline)
  if (credentialCheck.kind !== 'missing') {
    return null
  }
  console.warn(
    '[claude-accounts] Claude sign-in ended without valid credentials:',
    credentialCheck.error ?? credentialCheck.reason
  )
  return new Error(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE)
}

export function formatClaudeCommandExitError(args: {
  output: string
  code: number | null
  missingCli: boolean
}): Error {
  const trimmedOutput = redactProviderTokens(args.output).trim()
  if (trimmedOutput) {
    return new Error(`Claude command failed: ${trimmedOutput}`)
  }
  // A bare name means no install was found; the console that said so has already closed.
  if (args.missingCli) {
    return new HostCopyError('claudeCliNotFound')
  }
  return args.code === null
    ? new HostCopyError('claudeCommandExitedWithoutCode')
    : new HostCopyError('claudeCommandExited', { code: String(args.code) })
}

// Match account terminals; the token exchange after the browser callback needs the configured proxy.
export function claudeLoginEnv(
  configDir: string,
  browser: string | undefined,
  networkProxySettings: NetworkProxySettings | undefined
): NodeJS.ProcessEnv {
  return {
    ...buildConfiguredProxyEnv(networkProxySettings),
    CLAUDE_CONFIG_DIR: configDir,
    ...(browser ? { BROWSER: browser } : {})
  }
}

export function wslClaudeCommand(
  linuxPath: string,
  args: string[],
  browser: string | undefined
): string {
  const claude = `claude ${args.map(quotePosixShell).join(' ')}`
  const configDir = `CLAUDE_CONFIG_DIR=${quotePosixShell(linuxPath)}`
  if (!browser) {
    return `exec env ${configDir} ${claude}`
  }
  // WSL share writes lack execute permission; attempt chmod without blocking login on failure.
  const helper = quotePosixShell(browser)
  return `chmod 700 ${helper}; exec env ${configDir} BROWSER=${helper} ${claude}`
}
