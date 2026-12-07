import type { CliVaultProviderId } from '../../shared/cli-vault/cli-vault-types'
import type { CliVaultBundleFiles } from './cli-vault-file'

export type CliVaultSignInProgress = {
  profileName: string
  provider: CliVaultProviderId
  stream: 'stdout' | 'stderr'
  text: string
  verificationUrl?: string
  userCode?: string
}

type SignInProgressListener = (event: CliVaultSignInProgress) => void

const signInProgressListeners = new Set<SignInProgressListener>()

/** Human-only progress channel for Settings UI to display OAuth device codes & URLs during sign-in. */
export function subscribeCliVaultSignInProgress(listener: SignInProgressListener): () => void {
  signInProgressListeners.add(listener)
  return () => {
    signInProgressListeners.delete(listener)
  }
}

export function emitCliVaultSignInProgress(event: CliVaultSignInProgress): void {
  for (const listener of signInProgressListeners) {
    try {
      listener(event)
    } catch {
      // Never let a UI progress listener break sign-in.
    }
  }
}

const VERIFICATION_URL_RE = /https:\/\/[^\s"'<>]+/
const DEVICE_CODE_RE = /\b(?:code:\s*)?([A-Z0-9]{4}-[A-Z0-9]{4})\b/

export function extractOAuthDevicePrompt(text: string): {
  verificationUrl?: string
  userCode?: string
} {
  const urlMatch = VERIFICATION_URL_RE.exec(text)
  const codeMatch = DEVICE_CODE_RE.exec(text)
  return {
    ...(urlMatch ? { verificationUrl: urlMatch[0] } : {}),
    ...(codeMatch ? { userCode: codeMatch[1] } : {})
  }
}

/**
 * Strips inherited provider authentication/config env vars from `process.env` before applying the
 * explicitly supplied child environment, preserving `PATH` and intentional secret injection.
 */
export function buildSanitizedChildEnv(
  explicitEnv: Record<string, string>,
  stripEnvKeys: readonly string[] = [],
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...baseEnv }
  if (stripEnvKeys.length > 0) {
    if (platform === 'win32') {
      const stripLower = new Set(stripEnvKeys.map((k) => k.toLowerCase()))
      for (const key of Object.keys(next)) {
        if (stripLower.has(key.toLowerCase())) {
          delete next[key]
        }
      }
    } else {
      for (const key of stripEnvKeys) {
        delete next[key]
      }
    }
  }
  return { ...next, ...explicitEnv }
}

type HostBlock = {
  host: string
  startLine: number
  endLine: number
  hasOAuthToken: boolean
  indent: string
}

function parseGitHubHostsYaml(text: string): HostBlock[] {
  const lines = text.split(/\r?\n/)
  const blocks: HostBlock[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^([A-Za-z0-9._-]+):\s*$/.exec(lines[i] ?? '')
    if (match) {
      const prev = blocks.at(-1)
      if (prev) {
        prev.endLine = i
      }
      blocks.push({
        host: match[1]!,
        startLine: i,
        endLine: lines.length,
        hasOAuthToken: false,
        indent: '    '
      })
    }
  }
  for (const block of blocks) {
    for (let i = block.startLine + 1; i < block.endLine; i += 1) {
      const line = lines[i] ?? ''
      const indentMatch = /^(\s+)\S/.exec(line)
      if (indentMatch && block.indent === '    ') {
        block.indent = indentMatch[1]!
      }
      if (/^\s+oauth_token\s*:\s*\S/.test(line)) {
        block.hasOAuthToken = true
      }
    }
  }
  return blocks
}

function yamlScalar(value: string): string {
  return /[:#\s"'\\]/.test(value) ? JSON.stringify(value) : value
}

export type FetchGitHubTokenFn = (hostname: string) => Promise<string | null>

/**
 * Ensures keyring-backed GitHub CLI logins have their `oauth_token` captured into `hosts.yml`
 * before sealing, so the vaulted profile does not silently depend on the external OS keyring.
 */
export async function ensureGitHubTokensCaptured(
  files: CliVaultBundleFiles,
  fetchToken: FetchGitHubTokenFn
): Promise<{ ok: true; files: CliVaultBundleFiles } | { ok: false; message: string }> {
  const hostsKey =
    'hosts.yml' in files ? 'hosts.yml' : 'hosts.yaml' in files ? 'hosts.yaml' : 'hosts.yml'
  const rawYaml = files[hostsKey]?.toString('utf8') ?? ''
  const blocks = rawYaml ? parseGitHubHostsYaml(rawYaml) : []

  if (blocks.length === 0) {
    const token = await fetchToken('github.com')
    if (!token) {
      return {
        ok: false,
        message:
          'GitHub CLI credentials could not be captured from hosts.yml or the OS keyring. Sign in with `gh auth login` first.'
      }
    }
    return {
      ok: true,
      files: {
        ...files,
        [hostsKey]: Buffer.from(`github.com:\n    oauth_token: ${yamlScalar(token)}\n`, 'utf8')
      }
    }
  }

  const missingBlocks = blocks.filter((b) => !b.hasOAuthToken)
  if (missingBlocks.length === 0) {
    return { ok: true, files }
  }

  const lines = rawYaml.split(/\r?\n/)
  let capturedAny = blocks.some((b) => b.hasOAuthToken)
  // Insert from bottom to top so earlier line indices stay valid.
  for (let i = missingBlocks.length - 1; i >= 0; i -= 1) {
    const block = missingBlocks[i]!
    const token = await fetchToken(block.host)
    if (token) {
      lines.splice(block.startLine + 1, 0, `${block.indent}oauth_token: ${yamlScalar(token)}`)
      capturedAny = true
    }
  }

  if (!capturedAny) {
    return {
      ok: false,
      message:
        'GitHub CLI stores its token in the OS keyring and `gh auth token` could not retrieve it. Re-authenticate with `gh auth login` and try again.'
    }
  }

  const updated = lines.join('\n').endsWith('\n') ? lines.join('\n') : `${lines.join('\n')}\n`
  return {
    ok: true,
    files: { ...files, [hostsKey]: Buffer.from(updated, 'utf8') }
  }
}
