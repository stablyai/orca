import { realpath } from 'node:fs/promises'
import { validateHeaderName, validateHeaderValue } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isLoopbackAddress } from '../../../shared/network/loopback-address'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'
import { withoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import {
  checkClaudeLogin,
  claudeMcpLoginRenewalDue,
  type ClaudeLoginCheck
} from '../../claude-accounts/runtime-auth/claude-login-renewal-due'
import { hasClaudeSecureStorageOverride } from '../../claude-accounts/runtime-auth/environment'
import { stringRecord } from '../../mcp-skills/mcp-skill-entries'
import { toClaudeTrustKey } from '../configuration/claude-folder-trust-file'
import { resolveClaudeGitTrustRoot } from '../configuration/claude-git-trust-root'
import { resolveClaudeGlobalConfigFileAsync } from '../configuration/claude-folder-trust-file-async'
import { hasExplicitAuthHeader } from '../structured/mcp-skills/claude-mcp-skills'
import { asPlainRecord } from '#shared/validation/plain-record'

// Parsing blocks the main process, and a workspace controls its own file.
const MAX_PROJECT_CONFIG_BYTES = 256 * 1024
const MAX_USER_CONFIG_BYTES = 2 * 1024 * 1024

async function readConfig(path: string, maxBytes: number) {
  try {
    const { handle, stats } = await openLocalRegularFile(path)
    try {
      const bytes = await readLocalFileBounded(handle, maxBytes, stats.size)
      return asPlainRecord(JSON.parse(withoutByteOrderMark(bytes.toString('utf8'))))
    } finally {
      await handle.close()
    }
  } catch (error) {
    if (asPlainRecord(error)?.code === 'ENOENT') {
      return {}
    }
    return null
  }
}

function staticHeaders(value: unknown, url: URL): boolean {
  const headers = asPlainRecord(value)
  if (!headers || (url.protocol === 'http:' && !isLoopbackAddress(url.hostname))) {
    return false
  }
  try {
    for (const [name, field] of Object.entries(headers)) {
      if (typeof field !== 'string') {
        return false
      }
      validateHeaderName(name)
      validateHeaderValue(name, field)
    }
    return true
  } catch {
    return false
  }
}

function promptTarget(value: unknown) {
  const server = asPlainRecord(value)
  if (server?.type !== 'http' || server.disabled || 'headersHelper' in server) {
    return null
  }
  const { url, headers, oauth } = server
  if (
    typeof url !== 'string' ||
    !/^https?:\/\//i.test(url) ||
    !URL.canParse(url) ||
    (headers !== undefined && !staticHeaders(headers, new URL(url))) ||
    (oauth !== undefined && !asPlainRecord(oauth))
  ) {
    return null
  }
  // Claude must see the same static config for OAuth lookup, without expanding environment references.
  const target = {
    type: 'http',
    url,
    ...(headers !== undefined ? { headers } : {}),
    ...(oauth !== undefined ? { oauth } : {})
  }
  return JSON.stringify(target).includes('${') ? null : target
}

// Only Claude's user scope. Folder entries can shadow a name, never supply a probe target.
export async function claudeUserPromptServers(
  cwd: string,
  env: NodeJS.ProcessEnv,
  login?: ClaudeLoginCheck
) {
  const style = process.platform === 'win32' ? 'win32' : 'posix'
  const homeDir =
    readEnvironmentVariable(env, style === 'win32' ? 'USERPROFILE' : 'HOME', process.platform) ||
    homedir()
  const path = await resolveClaudeGlobalConfigFileAsync({ env, homeDir, style, cwd })
  const config = await readConfig(path, MAX_USER_CONFIG_BYTES)
  const servers = asPlainRecord(config?.mcpServers)
  if (!servers) {
    return {}
  }
  const project = await readConfig(join(cwd, '.mcp.json'), MAX_PROJECT_CONFIG_BYTES)
  if (!project) {
    return {}
  }
  // Claude keys disabled and local servers to the main checkout, also for linked worktrees.
  const projectRoot =
    (await resolveClaudeGitTrustRoot(cwd)) ?? (await realpath(cwd).catch(() => cwd))
  const folder = asPlainRecord(
    asPlainRecord(config?.projects)?.[toClaudeTrustKey(projectRoot, style)]
  )
  const excluded = new Set([
    ...Object.keys(asPlainRecord(project.mcpServers) ?? {}),
    ...Object.keys(asPlainRecord(folder?.mcpServers) ?? {}),
    ...(Array.isArray(folder?.disabledMcpServers) ? folder.disabledMcpServers : [])
  ])
  const targets = Object.entries(servers).flatMap(([name, value]) => {
    if (excluded.has(name) || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(name)) {
      return []
    }
    const target = promptTarget(value)
    return target ? [{ name, target }] : []
  })
  if (!targets.length) {
    return {}
  }
  // Such an override keeps the logins where the credential read does not look.
  const mcpLogins = hasClaudeSecureStorageOverride(env)
    ? undefined
    : (login ?? (await checkClaudeLogin(env))).mcpLogins
  // This run can end while Claude renews a server's login, losing its rotated single-use refresh token.
  return Object.fromEntries(
    targets
      .filter(({ name, target }) =>
        mcpLogins
          ? !claudeMcpLoginRenewalDue(mcpLogins, { name, url: target.url })
          : hasExplicitAuthHeader(stringRecord(target.headers))
      )
      .map(({ name, target }) => [name, target])
  )
}
