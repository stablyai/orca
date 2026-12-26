import { getGiteaAuthConfig } from '../auth-config'
import { deriveGiteaWebBaseUrl, getServerFile } from '../servers/gitea-server-store'

function isUnderWebBase(webBaseUrl: string, url: URL): boolean {
  let base: URL
  try {
    base = new URL(webBaseUrl)
  } catch {
    return false
  }
  if (base.host.toLowerCase() !== url.host.toLowerCase()) {
    return false
  }
  const basePath = base.pathname.replace(/\/+$/, '').toLowerCase()
  return !basePath || url.pathname.toLowerCase().startsWith(`${basePath}/`)
}

/** True when the URL lives on a Gitea server this host knows (a saved server, the Settings server URL or ORCA_GITEA_API_BASE_URL). */
export async function isConnectedGiteaUrl(input: string): Promise<boolean> {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return false
  }
  const envBase = (await getGiteaAuthConfig()).apiBaseUrl
  const apiBases = [
    ...(await getServerFile()).servers.map((server) => server.apiBaseUrl),
    ...(envBase ? [envBase] : [])
  ]
  return apiBases.some((apiBase) => isUnderWebBase(deriveGiteaWebBaseUrl(apiBase), url))
}
