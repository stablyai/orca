import { shell } from 'electron'
import {
  getOrcaCloudAuthConfig,
  isPackagedOrcaBuild
} from '../../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { cloudConsoleOrigin } from '../../orca-profiles/cloud-console/cloud-console-link'

function allowedAccountUrl(value: string, consoleOrigin?: string): string | null {
  const state = getOrcaCloudAuthConfig()
  if (!state.configured || !URL.canParse(value)) {
    return null
  }
  const url = new URL(value)
  if (url.username || url.password || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
    return null
  }
  const { config } = state
  const authorize = new URL(config.authorizeEndpoint)
  const allowed =
    (url.origin === authorize.origin && url.pathname === authorize.pathname) ||
    url.origin === new URL(config.apiBaseUrl).origin ||
    url.origin === cloudConsoleOrigin(config, process.env, !isPackagedOrcaBuild()) ||
    (url.protocol === 'https:' && url.origin === consoleOrigin)
  return allowed ? url.href : null
}

function allowedSignInPage(value: string): string | null {
  if (!URL.canParse(value)) {
    return null
  }
  const url = new URL(value)
  // A bot tool on this computer may serve its own sign-in page, as secure-oauth-fetch allows.
  const web =
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  return web && !url.username && !url.password ? url.href : null
}

export async function openBackendDesktopUrl(
  parsed:
    | { op: 'openExternal'; url: string; consoleOrigin?: string }
    | { op: 'openSignInPage'; url: string },
  signal?: AbortSignal
): Promise<null> {
  try {
    const url =
      parsed.op === 'openSignInPage'
        ? allowedSignInPage(parsed.url)
        : allowedAccountUrl(parsed.url, parsed.consoleOrigin)
    if (url && !signal?.aborted) {
      await shell.openExternal(url)
      return null
    }
  } catch {
    // Shell failures can include the entire sign-in or console link.
  }
  throw new Error('orca_cloud_auth_browser_open_failed')
}
