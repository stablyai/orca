import { isMap, isScalar, parseDocument, stringify } from 'yaml'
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

export type FetchGitHubTokenFn = (hostname: string) => Promise<string | null>

/**
 * Ensures keyring-backed GitHub CLI logins have their `oauth_token` captured into `hosts.yml`
 * before sealing, preserving existing hosts, users, comments, and other settings.
 */
export async function ensureGitHubTokensCaptured(
  files: CliVaultBundleFiles,
  fetchToken: FetchGitHubTokenFn
): Promise<{ ok: true; files: CliVaultBundleFiles } | { ok: false; message: string }> {
  const hostsKey =
    'hosts.yml' in files ? 'hosts.yml' : 'hosts.yaml' in files ? 'hosts.yaml' : 'hosts.yml'
  const rawYaml = files[hostsKey]?.toString('utf8') ?? ''

  if (!rawYaml.trim()) {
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
        [hostsKey]: Buffer.from(stringify({ 'github.com': { oauth_token: token } }), 'utf8')
      }
    }
  }

  const doc = parseDocument(rawYaml)
  if (doc.errors.length > 0) {
    return {
      ok: false,
      message: `Could not parse GitHub CLI ${hostsKey}: ${doc.errors[0]!.message}`
    }
  }

  if (!doc.contents) {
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
        [hostsKey]: Buffer.from(stringify({ 'github.com': { oauth_token: token } }), 'utf8')
      }
    }
  }

  if (!isMap(doc.contents)) {
    return {
      ok: false,
      message: `GitHub CLI ${hostsKey} must be a YAML mapping of hostnames.`
    }
  }

  let capturedAny = false
  let mutated = false
  for (const pair of doc.contents.items) {
    if (!isScalar(pair.key) || typeof pair.key.value !== 'string') {
      continue
    }
    const host = pair.key.value.trim()
    if (!host) {
      continue
    }
    if (!isMap(pair.value)) {
      if (pair.value !== null && (!isScalar(pair.value) || pair.value.value !== null)) {
        continue
      }
      const token = await fetchToken(host)
      if (token) {
        doc.setIn([host, 'oauth_token'], token)
        capturedAny = true
        mutated = true
      }
      continue
    }
    const existing: unknown = doc.getIn([host, 'oauth_token'])
    if (typeof existing === 'string' && existing.trim().length > 0) {
      capturedAny = true
      continue
    }
    const token = await fetchToken(host)
    if (token) {
      doc.setIn([host, 'oauth_token'], token)
      capturedAny = true
      mutated = true
    }
  }

  if (!capturedAny) {
    return {
      ok: false,
      message:
        'GitHub CLI stores its token in the OS keyring and `gh auth token` could not retrieve it. Re-authenticate with `gh auth login` and try again.'
    }
  }

  if (!mutated) {
    return { ok: true, files }
  }

  const serialized = doc.toString()
  const updated = serialized.endsWith('\n') ? serialized : `${serialized}\n`
  return {
    ok: true,
    files: { ...files, [hostsKey]: Buffer.from(updated, 'utf8') }
  }
}
