import { requestJsonAtBase } from './api-request'
import { getGiteaAuthConfig } from './auth-config'

export type GiteaAuthStatus = {
  authError?: string
  configured: boolean
  authenticated: boolean
  account: string | null
  baseUrl: string | null
  tokenConfigured: boolean
}

export async function getGiteaAuthStatus(): Promise<GiteaAuthStatus> {
  const config = getGiteaAuthConfig()
  const tokenConfigured = config.token !== null
  if (!config.apiBaseUrl && !tokenConfigured) {
    return {
      configured: false,
      authenticated: false,
      account: null,
      baseUrl: null,
      tokenConfigured: false
    }
  }
  if (!config.apiBaseUrl) {
    return {
      configured: false,
      authenticated: false,
      account: null,
      baseUrl: null,
      tokenConfigured
    }
  }

  if (!tokenConfigured) {
    const version = await requestJsonAtBase<{ version?: string }>(config.apiBaseUrl, '/version', {
      timeoutMs: 4000
    })
    return {
      configured: version !== null,
      authenticated: false,
      account: null,
      baseUrl: config.apiBaseUrl,
      tokenConfigured
    }
  }

  let authError: string | undefined
  const user = await requestJsonAtBase<{
    login?: string | null
    username?: string | null
    full_name?: string | null
  }>(config.apiBaseUrl, '/user', {
    timeoutMs: 4000,
    onFailure: async (response) => {
      if (response.status === 401 || response.status === 403) {
        authError = await readGiteaAuthDiagnostic(response)
      }
    }
  })
  return {
    configured: true,
    authenticated: user !== null,
    ...(authError ? { authError } : {}),
    account: user?.login ?? user?.username ?? user?.full_name ?? null,
    baseUrl: config.apiBaseUrl,
    tokenConfigured
  }
}

/** Only recognized auth diagnostics enter Settings. A proxy body may contain credentials. */
async function readGiteaAuthDiagnostic(response: Response): Promise<string | undefined> {
  const reader = response.body?.getReader()
  if (!reader) {
    return undefined
  }
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      bytes += value.byteLength
      if (bytes > 8192) {
        await reader.cancel()
        return undefined
      }
      chunks.push(value)
    }
    const data: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (
      !data ||
      typeof data !== 'object' ||
      !('message' in data) ||
      typeof data.message !== 'string'
    ) {
      return undefined
    }
    const message = data.message.trim()
    const requiredScope =
      /^(token does not have at least one of required scope\(s\), required=\[read:user\])(?:, token scope=|$)/i.exec(
        message
      )
    if (requiredScope) {
      return requiredScope[1]
    }
    if (
      /^(?:unauthorized|forbidden|invalid access token|invalid token|token (?:has expired|is expired|is revoked))[.!]?$/i.test(
        message
      )
    ) {
      return message
    }
    return undefined
  } finally {
    reader.releaseLock()
  }
}
