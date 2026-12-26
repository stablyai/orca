// Environment tokens override keyring credentials and cannot be refreshed through gh auth refresh.
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { ghTokenEnvVarForHost } from '../../../shared/github/accounts/account-binding'
import type {
  GhAuthDiagnostic,
  GhAuthAccount,
  GhAuthEnvToken
} from '../../../shared/github/accounts/auth-types'
import { errorMessage } from '../../../shared/errors/error-message'

function toGhAuthEnvToken(label: string): GhAuthEnvToken | null {
  if (
    label === 'GITHUB_TOKEN' ||
    label === 'GH_TOKEN' ||
    label === 'GITHUB_ENTERPRISE_TOKEN' ||
    label === 'GH_ENTERPRISE_TOKEN'
  ) {
    return label
  }
  return null
}

// ProjectV2 and surrounding repository/organization queries require these scopes.
const REQUIRED_SCOPES = ['project', 'read:org', 'repo'] as const

/** gh auth status has used both streams; accept either supplied diagnostic text. */
export function parseAuthStatus(text: string): GhAuthAccount[] {
  const accounts: GhAuthAccount[] = []
  let currentHost: string | null = null
  let current: GhAuthAccount | null = null
  const flushCurrent = (): void => {
    if (current) {
      accounts.push(current)
      current = null
    }
  }
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\r$/, '')
    // Accept single-label Enterprise hosts and optional trailing colons.
    const hostMatch = line.match(/^([a-z0-9][a-z0-9.-]*(?::\d+)?)\s*:?\s*$/i)
    if (hostMatch && !/^logged\b/i.test(line)) {
      flushCurrent()
      currentHost = hostMatch[1]
      continue
    }
    // Non-logged-in `X` entries (failed, timeout, expired, rejected refresh) still emit `Active account:`.
    if (
      /^\s*[X\u2717]\s+(?!Token scopes:)/i.test(line) ||
      /(?:Failed|Timeout trying) to log in\b/i.test(line)
    ) {
      flushCurrent()
      continue
    }
    // gh before 2.40 prints `Logged in to <host> as <user>`, one account per host.
    const loggedIn = line.match(/Logged in to (\S+) (?:account|as) (\S+)(?:\s+\(([^)]+)\))?/i)
    if (loggedIn) {
      flushCurrent()
      // Inline host labels survive unfamiliar section-header formats.
      const host = loggedIn[1] || currentHost || 'github.com'
      const sourceLabel = (loggedIn[3] ?? '').trim()
      const envToken = toGhAuthEnvToken(sourceLabel)
      current = {
        host,
        user: loggedIn[2],
        active: false,
        envToken,
        source: envToken ? 'env' : 'keyring',
        scopes: []
      }
      continue
    }
    if (!current) {
      continue
    }
    const activeMatch = line.match(/Active account:\s*(true|false)/i)
    if (activeMatch) {
      current.active = activeMatch[1].toLowerCase() === 'true'
      continue
    }
    const scopesMatch = line.match(/Token scopes:\s*(.+)$/i)
    if (scopesMatch) {
      current.scopes = scopesMatch[1]
        .split(',')
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean)
    }
  }
  flushCurrent()
  return accounts
}

// Unpinned gh calls use go-gh's defaultHost: GH_HOST, else the only hosts.yml host, else github.com.
function ghDefaultHost(accounts: GhAuthAccount[]): string {
  const envHost = process.env.GH_HOST?.trim().toLowerCase()
  if (envHost) {
    return envHost
  }
  const hosts = new Set(accounts.filter((a) => !a.envToken).map((a) => a.host.toLowerCase()))
  return hosts.size === 1 ? [...hosts][0] : 'github.com'
}

export async function diagnoseGhAuth(
  requiredHost?: string,
  execOptions: { cwd?: string; wslDistro?: string } = {}
): Promise<GhAuthDiagnostic> {
  let raw = ''
  let ghAvailable = true
  try {
    // Capture diagnostics even on nonzero exit; use the repo runtime so inventory matches token resolution.
    const { stdout, stderr } = await ghExecFileAsync(['auth', 'status'], {
      ...(execOptions.cwd ? { cwd: execOptions.cwd } : {}),
      ...(execOptions.wslDistro ? { wslDistro: execOptions.wslDistro } : {})
    })
    raw = `${stdout}\n${stderr}`
  } catch (err) {
    const stderr =
      err && typeof err === 'object' && 'stderr' in err
        ? String((err as { stderr?: unknown }).stderr ?? '')
        : ''
    const stdout =
      err && typeof err === 'object' && 'stdout' in err
        ? String((err as { stdout?: unknown }).stdout ?? '')
        : ''
    raw = `${stdout}\n${stderr}`
    if (!raw.trim()) {
      const message = errorMessage(err)
      if (/ENOENT|not found|command not found/i.test(message)) {
        ghAvailable = false
      }
      raw = message
    }
  }
  const accounts = parseAuthStatus(raw)
  // Diagnose only the requested host's account; other hosts' scopes do not apply.
  const normalizedRequiredHost = requiredHost?.trim().toLowerCase() || null
  const diagnosedHost = normalizedRequiredHost ?? ghDefaultHost(accounts)
  const hostAccounts = accounts.filter((a) => a.host.toLowerCase() === diagnosedHost)
  // gh < 2.40 omits `Active account:` lines; when present, an inactive account is not active.
  const hasActiveFlag = /Active account:\s*(?:true|false)/i.test(raw)
  const active =
    hostAccounts.find((a) => a.active) ?? (hasActiveFlag ? null : (hostAccounts[0] ?? null))
  const envTokenInProcess: GhAuthEnvToken | null =
    ghTokenEnvVarForHost(diagnosedHost) === 'GH_ENTERPRISE_TOKEN'
      ? process.env.GH_ENTERPRISE_TOKEN
        ? 'GH_ENTERPRISE_TOKEN'
        : process.env.GITHUB_ENTERPRISE_TOKEN
          ? 'GITHUB_ENTERPRISE_TOKEN'
          : null
      : process.env.GH_TOKEN
        ? 'GH_TOKEN'
        : process.env.GITHUB_TOKEN
          ? 'GITHUB_TOKEN'
          : null
  const missingScopes = active
    ? REQUIRED_SCOPES.filter((s) => !active.scopes.includes(s))
    : [...REQUIRED_SCOPES]
  // Unsetting an environment token helps only when keyring credentials exist for the same host.
  const keyringFallback =
    active || envTokenInProcess ? (hostAccounts.find((a) => a.source === 'keyring') ?? null) : null
  return {
    ghAvailable,
    activeAccount: active,
    accounts,
    envTokenInProcess,
    missingScopes,
    requiredScopes: [...REQUIRED_SCOPES],
    hasKeyringFallback: Boolean(keyringFallback && keyringFallback !== active),
    requiredHost: normalizedRequiredHost,
    requiredHostAuthenticated: normalizedRequiredHost ? hostAccounts.length > 0 : null
  }
}
