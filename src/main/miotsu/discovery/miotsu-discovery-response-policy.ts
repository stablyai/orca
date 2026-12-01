import { parseDiscoveryUrl } from '../../../shared/saelix-connect/discovery-url'
import type { MiotsuConnectionError } from '../../../shared/miotsu/miotsu-connection-error'

export type MiotsuRedirectResult =
  | { ok: true; url: URL }
  | { ok: false; error: MiotsuConnectionError }

export function resolveMiotsuRedirect(
  current: URL,
  location: string,
  allowLoopbackHttp: boolean
): MiotsuRedirectResult {
  let target: URL
  try {
    target = new URL(location, current)
  } catch {
    return {
      ok: false,
      error: { code: 'manifest_redirect_invalid', message: 'redirect Location is not a URL' }
    }
  }
  const parsed = parseDiscoveryUrl(target.toString(), {
    allowLoopbackHttp,
    allowQueryAndFragment: true
  })
  if (!parsed.ok) {
    return {
      ok: false,
      error: {
        code: 'manifest_redirect_invalid',
        message: `redirect target is invalid: ${parsed.reason}`
      }
    }
  }
  return { ok: true, url: parsed.url }
}

export function isJsonContentType(value: string | null): boolean {
  if (value === null) {
    return false
  }
  const parts = value.split(';').map((part) => part.trim().toLowerCase())
  return parts[0] === 'application/json' && parts.slice(1).every((part) => part === 'charset=utf-8')
}

export async function cancelMiotsuResponseBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined)
}

export function mapMiotsuTransportError(error: unknown): MiotsuConnectionError {
  if (isTlsError(error)) {
    return {
      code: 'tls_untrusted',
      message: 'the server certificate is not trusted by the operating system trust store'
    }
  }
  return { code: 'discovery_unreachable', message: 'the discovery request did not complete' }
}

function isTlsError(error: unknown): boolean {
  if (!isRecord(error)) {
    return false
  }
  if (error.cause !== undefined && isTlsError(error.cause)) {
    return true
  }
  const code = typeof error.code === 'string' ? error.code : ''
  if (
    code.startsWith('ERR_TLS_') ||
    code.startsWith('ERR_SSL_') ||
    code === 'EPROTO' ||
    code.includes('CERT')
  ) {
    return true
  }
  const message = typeof error.message === 'string' ? error.message : ''
  return /certificate|self[- ]signed|cert_|ssl/i.test(message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
